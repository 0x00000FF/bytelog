using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Bytelog.Api.Translation;

/// <summary>A model a provider offers, for the admin's picker.</summary>
public sealed record LlmModel(string Id, string? Name);

/// <summary>A provider's model list, or why there is none (an error code).</summary>
public sealed record LlmModelList(IReadOnlyList<LlmModel> Models, string? Error = null)
{
    public static LlmModelList Fail(string code) => new([], code);
}

/// <summary>Plumbing shared by the providers called over plain HTTP (everyone but Anthropic).</summary>
public static partial class LlmHttp
{
    /// <summary>The named HttpClient: no client-wide timeout (each call sets its own), no redirects.</summary>
    public const string ClientName = "llm";

    /// <summary>A whole translation, however long the post.</summary>
    public static readonly TimeSpan TotalTimeout = TimeSpan.FromMinutes(20);

    /// <summary>The longest wait for the next byte: before the reply starts (a model may think first) and between chunks.</summary>
    public static readonly TimeSpan IdleTimeout = TimeSpan.FromMinutes(5);

    /// <summary>A model list.</summary>
    public static readonly TimeSpan ListTimeout = TimeSpan.FromSeconds(20);

    private const int MaxErrorBody = 64 * 1024;

    public static void Configure(IServiceCollection services) =>
        services.AddHttpClient(ClientName, c => c.Timeout = Timeout.InfiniteTimeSpan)
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
            {
                ConnectTimeout = TimeSpan.FromSeconds(15),
                PooledConnectionLifetime = TimeSpan.FromMinutes(5),
                // A redirect would carry custom key headers (x-goog-api-key) to wherever it points.
                AllowAutoRedirect = false,
                AutomaticDecompression = System.Net.DecompressionMethods.All,
            });

    /// <summary>
    /// What a provider's error body says, as far as mapping it to a code goes. The message is read
    /// only to recognise an unknown model; none of it is ever logged or stored (it may quote the key).
    /// </summary>
    public sealed record ErrorInfo(string? Code, string? Type, string? Status, IReadOnlyList<string> Reasons, string? Message)
    {
        public static readonly ErrorInfo None = new(null, null, null, [], null);

        public bool Has(params string[] values) =>
            values.Any(v => string.Equals(v, Code, StringComparison.OrdinalIgnoreCase)
                || string.Equals(v, Type, StringComparison.OrdinalIgnoreCase)
                || string.Equals(v, Status, StringComparison.OrdinalIgnoreCase)
                || Reasons.Contains(v, StringComparer.OrdinalIgnoreCase));

        public bool UnknownModel => Has("model_not_found", "1211") || (Message is not null && UnknownModelText().IsMatch(Message));
        public bool Quota => Has("insufficient_quota", "insufficient_balance", "1113");
        public bool Refused => Has("content_filter", "content_policy_violation", "1301");
        public bool BadKey => Has("API_KEY_INVALID", "invalid_api_key", "UNAUTHENTICATED", "PERMISSION_DENIED");
        public bool Busy => Has("rate_limit_error", "rate_limit_exceeded", "overloaded_error", "server_overloaded", "RESOURCE_EXHAUSTED", "UNAVAILABLE");
    }

    [GeneratedRegex(@"\bmodel\b.*\b(not exist|does not exist|not found|unknown)\b|\b(unknown|invalid) model\b",
        RegexOptions.IgnoreCase | RegexOptions.Singleline)]
    private static partial Regex UnknownModelText();

    /// <summary>Reads <c>{ error: { code, type, status, message, details: [{ reason }] } }</c> (OpenAI, GLM, Gemini) or a bare <c>{ error: "…" }</c>.</summary>
    public static ErrorInfo ParseError(string? body)
    {
        if (string.IsNullOrWhiteSpace(body)) return ErrorInfo.None;
        try
        {
            using var doc = JsonDocument.Parse(body);
            return ParseError(doc.RootElement);
        }
        catch (JsonException)
        {
            return ErrorInfo.None;
        }
    }

    public static ErrorInfo ParseError(JsonElement root)
    {
        if (root.ValueKind == JsonValueKind.Array && root.GetArrayLength() > 0) root = root[0];   // Gemini wraps it sometimes
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("error", out var e)) return ErrorInfo.None;
        if (e.ValueKind == JsonValueKind.String) return new ErrorInfo(null, null, null, [], e.GetString());
        if (e.ValueKind != JsonValueKind.Object) return ErrorInfo.None;
        var reasons = new List<string>();
        if (e.TryGetProperty("details", out var details) && details.ValueKind == JsonValueKind.Array)
            foreach (var d in details.EnumerateArray())
                if (d.ValueKind == JsonValueKind.Object && d.TryGetProperty("reason", out var r) && r.ValueKind == JsonValueKind.String)
                    reasons.Add(r.GetString()!);
        return new ErrorInfo(Scalar(e, "code"), Scalar(e, "type"), Scalar(e, "status"), reasons, Scalar(e, "message"));
    }

    private static string? Scalar(JsonElement o, string name) =>
        o.TryGetProperty(name, out var v) ? v.ValueKind switch
        {
            JsonValueKind.String => v.GetString(),
            JsonValueKind.Number => v.GetRawText(),
            _ => null,
        } : null;

    /// <summary>How a failed translation call ends.</summary>
    /// <param name="Rejected">A 400/422 that names nothing we recognise: for a server of unknown abilities, maybe the output format.</param>
    public static (TranslationOutcome Outcome, bool Rejected) FromStatus(int status, ErrorInfo e)
    {
        if (e.Refused) return (TranslationOutcome.Fail("translate.refused"), false);
        if (e.Quota || status == 402) return (TranslationOutcome.Fail("llm.quota"), false);
        if (status is 401 or 403 || e.BadKey) return (TranslationOutcome.Fail("llm.auth"), false);
        if (status == 404 || e.UnknownModel) return (TranslationOutcome.Fail("llm.model"), false);
        if (status is 408 or 429 || status >= 500) return (TranslationOutcome.Later, false);
        return (TranslationOutcome.Fail("llm.error"), status is 400 or 422);
    }

    /// <summary>How a failed model list ends.</summary>
    public static string ListError(int status, ErrorInfo e) =>
        status is 401 or 403 || e.BadKey ? "llm.auth"
        : status == 429 && !e.Quota ? "llm.rate_limited"
        : "llm.models_unavailable";

    /// <summary>The start of an error body; enough to read its code, never the whole of a huge page.</summary>
    public static async Task<string> ReadErrorBodyAsync(HttpResponseMessage res, CancellationToken ct)
    {
        try
        {
            await using var s = await res.Content.ReadAsStreamAsync(ct);
            var buf = new byte[MaxErrorBody];
            var n = 0;
            int read;
            while (n < buf.Length && (read = await s.ReadAsync(buf.AsMemory(n), ct)) > 0) n += read;
            return Encoding.UTF8.GetString(buf, 0, n);
        }
        catch (Exception e) when (e is IOException or HttpRequestException)
        {
            return "";
        }
    }

    /// <summary>The most a provider's answer may be: far more than any translation or model list.</summary>
    public const long MaxResponseBytes = 32L * 1024 * 1024;

    /// <summary>
    /// The response body, cut off with an <see cref="IOException"/> past <see cref="MaxResponseBytes"/>:
    /// the provider's address is a setting, and an endpoint that never stops sending must not fill memory.
    /// </summary>
    public static async Task<Stream> ReadBodyAsync(HttpResponseMessage res, CancellationToken ct) =>
        new CappedStream(await res.Content.ReadAsStreamAsync(ct), MaxResponseBytes);

    private sealed class CappedStream(Stream inner, long max) : Stream
    {
        private long _read;

        private int Count(int n)
        {
            if ((_read += n) > max) throw new IOException("The response is larger than allowed.");
            return n;
        }

        public override int Read(byte[] buffer, int offset, int count) => Count(inner.Read(buffer, offset, count));
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) =>
            Count(await inner.ReadAsync(buffer, cancellationToken));
        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
            ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => _read; set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        protected override void Dispose(bool disposing) { if (disposing) inner.Dispose(); base.Dispose(disposing); }
        public override ValueTask DisposeAsync() => inner.DisposeAsync();
    }

    public static bool IsEventStream(HttpResponseMessage res) =>
        res.Content.Headers.ContentType?.MediaType is { } t && t.Contains("event-stream", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// The <c>data:</c> payloads of a server-sent event stream (multi-line data joined with newlines),
    /// pushing the idle deadline back on every line.
    /// </summary>
    public static async IAsyncEnumerable<string> ReadSseAsync(Stream stream, CancellationTokenSource idle,
        [EnumeratorCancellation] CancellationToken ct)
    {
        using var reader = new StreamReader(stream, Encoding.UTF8);
        var data = new StringBuilder();
        while (await reader.ReadLineAsync(ct) is { } line)
        {
            idle.CancelAfter(IdleTimeout);
            if (line.Length == 0)
            {
                if (data.Length > 0) { yield return data.ToString(); data.Clear(); }
                continue;
            }
            if (line.StartsWith(':')) continue;
            if (line.StartsWith("data:", StringComparison.Ordinal))
            {
                if (data.Length > 0) data.Append('\n');
                data.Append(line.AsSpan(line.Length > 5 && line[5] == ' ' ? 6 : 5));
            }
        }
        if (data.Length > 0) yield return data.ToString();
    }

    /// <summary>
    /// The JSON object in a reply that wasn't held to a schema: without a reasoning model's
    /// <c>&lt;think&gt;</c> block or a Markdown code fence around it.
    /// </summary>
    public static string ExtractJson(string text)
    {
        var s = ThinkBlock().Replace(text, "").Trim();
        var start = s.IndexOf('{');
        var end = s.LastIndexOf('}');
        return start >= 0 && end > start ? s[start..(end + 1)] : s;
    }

    [GeneratedRegex(@"^\s*<think>.*?</think>", RegexOptions.Singleline)]
    private static partial Regex ThinkBlock();

    /// <summary>Reads the reply text as the translation.</summary>
    public static TranslationOutcome Parse(string text, string? title, string body) =>
        TranslationRules.TryParse(ExtractJson(text), title is not null, body.Length > 0, out var tTitle, out var tBody)
            ? new TranslationOutcome(true, tTitle, tBody)
            : TranslationOutcome.Fail("translate.invalid");
}
