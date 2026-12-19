using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Bytelog.Api.Security;
using Bytelog.Api.Translation;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;

namespace Bytelog.Api.Tests;

/// <summary>
/// A local stand-in for a provider's HTTP API: records each request and answers it with the test's
/// handler. A bare HTTP/1.1 server on a loopback port the OS picks (HttpListener re-binds its port on
/// Stop, which collides under parallel tests); every answer closes its connection.
/// </summary>
internal sealed class StandIn : IAsyncDisposable
{
    /// <summary>Tests with stand-ins run one at a time.</summary>
    public const string Collection = "stand-in servers";

    public sealed record Request(string Method, string PathAndQuery, Dictionary<string, string?> Headers, string Body)
    {
        public JsonElement Json => JsonDocument.Parse(Body).RootElement;
    }

    /// <summary>What the handler fills in; sent when it returns.</summary>
    public sealed class Response
    {
        public int StatusCode { get; set; } = 200;
        public string ContentType { get; set; } = "application/json";
        public Dictionary<string, string> Headers { get; } = new(StringComparer.OrdinalIgnoreCase);
        public MemoryStream OutputStream { get; } = new();
    }

    private readonly TcpListener _tcp = new(IPAddress.Loopback, 0);
    private readonly CancellationTokenSource _stop = new();
    private readonly Task _loop;
    public ConcurrentQueue<Request> Requests { get; } = new();
    public string Url { get; }

    public StandIn(Func<Request, Response, Task> answer)
    {
        _tcp.Start();
        Url = $"http://127.0.0.1:{((IPEndPoint)_tcp.LocalEndpoint).Port}";
        _loop = Task.Run(async () =>
        {
            var open = new List<Task>();
            while (!_stop.IsCancellationRequested)
            {
                TcpClient client;
                try { client = await _tcp.AcceptTcpClientAsync(_stop.Token); }
                catch (Exception e) when (e is OperationCanceledException or SocketException or ObjectDisposedException) { break; }
                open.Add(ServeAsync(client, answer));
            }
            await Task.WhenAll(open);
        });
    }

    private async Task ServeAsync(TcpClient client, Func<Request, Response, Task> answer)
    {
        using (client)
        {
            try
            {
                var stream = client.GetStream();
                var head = new List<byte>();
                while (head.Count < 4 || !(head[^4] == '\r' && head[^3] == '\n' && head[^2] == '\r' && head[^1] == '\n'))
                {
                    var b = stream.ReadByte();
                    if (b < 0) return;
                    head.Add((byte)b);
                }
                var lines = Encoding.ASCII.GetString(head.ToArray()).Split("\r\n");
                var first = lines[0].Split(' ');
                var headers = new Dictionary<string, string?>();
                foreach (var l in lines.Skip(1).Where(l => l.Contains(':')))
                {
                    var i = l.IndexOf(':');
                    var name = l[..i].Trim().ToLowerInvariant();
                    var value = l[(i + 1)..].Trim();
                    headers[name] = headers.TryGetValue(name, out var prev) ? $"{prev}, {value}" : value;
                }
                var length = headers.TryGetValue("content-length", out var cl) && int.TryParse(cl, out var n) ? n : 0;
                var body = new byte[length];
                await stream.ReadExactlyAsync(body);
                var req = new Request(first[0], first[1], headers, Encoding.UTF8.GetString(body));
                Requests.Enqueue(req);

                var res = new Response();
                await answer(req, res);
                var payload = res.OutputStream.ToArray();
                var sb = new StringBuilder($"HTTP/1.1 {res.StatusCode} X\r\nContent-Type: {res.ContentType}\r\nContent-Length: {payload.Length}\r\nConnection: close\r\n");
                foreach (var (k, v) in res.Headers) sb.Append($"{k}: {v}\r\n");
                sb.Append("\r\n");
                await stream.WriteAsync(Encoding.ASCII.GetBytes(sb.ToString()));
                await stream.WriteAsync(payload);
            }
            catch (Exception e) when (e is IOException or SocketException or EndOfStreamException) { }
        }
    }

    public Request Last => Requests.Last();

    public async ValueTask DisposeAsync()
    {
        _stop.Cancel();
        _tcp.Stop();
        await _loop;
        _stop.Dispose();
    }

    public static async Task Json(Response res, int status, object body)
    {
        res.StatusCode = status;
        res.ContentType = "application/json";
        await res.OutputStream.WriteAsync(Encoding.UTF8.GetBytes(body as string ?? JsonSerializer.Serialize(body)));
    }

    public static async Task Sse(Response res, IEnumerable<object> events, bool done = true)
    {
        res.ContentType = "text/event-stream";
        var sb = new StringBuilder();
        foreach (var e in events) sb.Append("data: ").Append(e as string ?? JsonSerializer.Serialize(e)).Append("\n\n");
        if (done) sb.Append("data: [DONE]\n\n");
        await res.OutputStream.WriteAsync(Encoding.UTF8.GetBytes(sb.ToString()));
    }
}

internal sealed class TestHttpFactory : IHttpClientFactory
{
    public HttpClient CreateClient(string name) =>
        new(new SocketsHttpHandler { AllowAutoRedirect = false }) { Timeout = Timeout.InfiniteTimeSpan };
}

/// <summary>Keeps every log line, to check none of them carries a key or a provider's words.</summary>
internal sealed class ListLogger<T> : ILogger<T>
{
    public List<string> Lines { get; } = [];
    public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
    public bool IsEnabled(LogLevel logLevel) => true;
    public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
    {
        lock (Lines) Lines.Add(formatter(state, exception) + (exception is null ? "" : " " + exception));
    }
}

public class LlmSettingsTests
{
    private static LlmSettingsStore Store(SecretBox box) => new(NpgsqlDataSource.Create("Host=127.0.0.1;Database=none"), box);

    [Fact]
    public void Old_anthropic_settings_read_as_the_anthropic_provider_with_its_key()
    {
        var box = new SecretBox(new byte[32]);
        var sealedKey = Convert.ToBase64String(box.Seal(Encoding.UTF8.GetBytes("sk-ant-old"), "bytelog:llm:anthropic"));
        var s = LlmSettingsStore.FromJson($$"""{"enabled":true,"model":"claude-sonnet-5-5","apiKeySealed":"{{sealedKey}}"}""");
        Assert.Equal(LlmProviders.Anthropic, s.Provider);
        Assert.Equal("claude-sonnet-5-5", s.Model);
        Assert.True(s.HasKey(LlmProviders.Anthropic));
        Assert.True(s.Configured);
        Assert.Equal("sk-ant-old", Store(box).OpenKey(s, LlmProviders.Anthropic));
        var t = Store(box).Target(s)!;
        Assert.Equal("anthropic:claude-sonnet-5-5", t.Label);
        Assert.DoesNotContain("sk-ant-old", t.ToString());

        // Written back in the new shape, without the old field, and read the same.
        var json = LlmSettingsStore.ToJson(s);
        Assert.DoesNotContain("apiKeySealed", json);
        var again = LlmSettingsStore.FromJson(json);
        Assert.Equal("sk-ant-old", Store(box).OpenKey(again, LlmProviders.Anthropic));
        Assert.Equal(s.Model, again.Model);
    }

    [Fact]
    public void Nothing_stored_is_anthropic_with_the_default_model_and_no_keys()
    {
        var s = LlmSettingsStore.FromJson(null);
        Assert.Equal((false, "anthropic", "claude-opus-5-5", "global"), (s.Enabled, s.Provider, s.Model, s.Region));
        Assert.Empty(s.Keys);
        Assert.False(s.Usable);
    }

    [Fact]
    public void Keys_are_kept_per_provider_and_never_in_the_dto()
    {
        var box = new SecretBox(new byte[32]);
        var keys = new Dictionary<string, string>
        {
            ["openai"] = Convert.ToBase64String(box.Seal("sk-openai-x"u8, LlmSettingsStore.Aad("openai", null))),
            ["glm"] = Convert.ToBase64String(box.Seal("glm-key-x"u8, LlmSettingsStore.Aad("glm", null))),
        };
        var s = new LlmSettings(true, "glm", "glm-4.6", null, "china", keys, new Dictionary<string, string> { ["glm"] = "glm-4.6", ["openai"] = "gpt-5" });
        var dto = LlmSettingsStore.ToDto(s, []);
        Assert.Equal(LlmProviders.All, dto.Providers.Keys);
        Assert.True(dto.Providers["openai"].ApiKeySet);
        Assert.True(dto.Providers["glm"].ApiKeySet);
        Assert.False(dto.Providers["anthropic"].ApiKeySet);
        Assert.Equal("gpt-5", dto.Providers["openai"].Model);
        var json = JsonSerializer.Serialize(dto, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        Assert.DoesNotContain(keys["openai"], json);
        Assert.Contains("\"openai_compatible\":{\"apiKeySet\":false", json);

        var t = Store(box).Target(s)!;
        Assert.Equal(("glm", "glm-key-x", LlmProviders.GlmChinaBaseUrl), (t.Provider, t.ApiKey, t.BaseUrl));
        Assert.Equal("glm:glm-4.6", t.Label);
    }

    [Fact]
    public void A_self_hosted_key_opens_only_for_the_address_it_was_saved_for()
    {
        var box = new SecretBox(new byte[32]);
        var sealedKey = Convert.ToBase64String(box.Seal("local-key"u8, LlmSettingsStore.Aad("openai_compatible", "http://localhost:11434/v1")));
        var keys = new Dictionary<string, string> { ["openai_compatible"] = sealedKey };
        var models = new Dictionary<string, string> { ["openai_compatible"] = "llama3" };
        var s = new LlmSettings(true, "openai_compatible", "llama3", "http://localhost:11434/v1", "global", keys, models);
        Assert.Equal("local-key", Store(box).OpenKey(s, "openai_compatible"));
        Assert.Null(Store(box).OpenKey(s with { BaseUrl = "https://elsewhere.example/v1" }, "openai_compatible"));
        // No key is fine for a self-hosted server.
        var open = s with { Keys = new Dictionary<string, string>() };
        Assert.True(open.Configured);
        Assert.Null(Store(box).Target(open)!.ApiKey);
        Assert.False((open with { BaseUrl = null }).Usable);
    }

    [Theory]
    [InlineData("http://localhost:11434/v1/", "http://localhost:11434/v1")]
    [InlineData(" https://openrouter.ai/api/v1 ", "https://openrouter.ai/api/v1")]
    [InlineData("http://10.0.0.5:8000", "http://10.0.0.5:8000")]
    [InlineData("ftp://example.com/v1", null)]
    [InlineData("localhost:11434", null)]
    [InlineData("https://user:pass@example.com/v1", null)]
    [InlineData("https://example.com/v1?key=x", null)]
    [InlineData("https://example.com/v1#x", null)]
    [InlineData("https://exa mple.com/v1", null)]
    [InlineData("", null)]
    public void Base_urls_are_http_or_https_without_credentials(string raw, string? expected)
        => Assert.Equal(expected, LlmProviders.NormalizeBaseUrl(raw));

    [Theory]
    [InlineData("gpt-5", true)]
    [InlineData("models/gemini-2.5-pro", true)]
    [InlineData("qwen3:32b", true)]
    [InlineData("", false)]
    [InlineData("gpt 5", false)]
    [InlineData("gpt-5\n", false)]
    public void Model_ids_are_free_text_without_whitespace(string model, bool ok)
    {
        Assert.Equal(ok, LlmProviders.IsModelId(model));
        Assert.False(LlmProviders.IsModelId(new string('m', 201)));
    }

    [Fact]
    public void Each_provider_has_its_api_root()
    {
        Assert.Equal("https://api.openai.com/v1", LlmProviders.BaseUrlFor("openai", "global", null));
        Assert.Equal("https://generativelanguage.googleapis.com/v1beta", LlmProviders.BaseUrlFor("gemini", "global", null));
        Assert.Equal("https://api.deepseek.com", LlmProviders.BaseUrlFor("deepseek", "global", null));
        Assert.Equal("https://api.z.ai/api/paas/v4", LlmProviders.BaseUrlFor("glm", "global", null));
        Assert.Equal("https://open.bigmodel.cn/api/paas/v4", LlmProviders.BaseUrlFor("glm", "china", null));
        Assert.Equal("http://x:1/v1", LlmProviders.BaseUrlFor("openai_compatible", "global", "http://x:1/v1"));
        Assert.Null(LlmProviders.BaseUrlFor("anthropic", "global", null));
    }
}

/// <summary>OpenAI, DeepSeek, GLM and OpenAI-compatible servers, against a local stand-in for Chat Completions.</summary>
[Collection(StandIn.Collection)]
public class OpenAiChatTranslatorTests
{
    private const string Key = "sk-test-secret-123";

    private static object Chunk(string? content = null, string? finish = null, string? refusal = null) => new
    {
        id = "c1", @object = "chat.completion.chunk",
        choices = new[] { new { index = 0, delta = new { content, refusal }, finish_reason = finish } },
    };

    private static Func<StandIn.Request, StandIn.Response, Task> Streamed(string text, string finish = "stop") => (_, res) =>
        StandIn.Sse(res, text.Chunk(9).Select(c => Chunk(new string(c))).Append(Chunk(finish: finish)));

    private static Func<StandIn.Request, StandIn.Response, Task> Error(int status, object? error = null) => (_, res) =>
        StandIn.Json(res, status, new { error = error ?? new { message = $"Incorrect API key provided: {Key}", type = "invalid_request_error" } });

    private static async Task<(TranslationOutcome Outcome, StandIn Server, ListLogger<OpenAiChatTranslator> Log)> RunAsync(
        string provider, Func<StandIn.Request, StandIn.Response, Task> answer, string model = "m-1", string? key = Key,
        OpenAiChatTranslator? translator = null, ListLogger<OpenAiChatTranslator>? log = null)
    {
        log ??= new ListLogger<OpenAiChatTranslator>();
        translator ??= new OpenAiChatTranslator(new TestHttpFactory(), log);
        var server = new StandIn(answer);
        await using (server)
        {
            var outcome = await translator.TranslateAsync(new LlmTarget(provider, model, key, server.Url + "/v1"), "ko", "en", "제목", "본문", CancellationToken.None);
            return (outcome, server, log);
        }
    }

    [Fact]
    public async Task OpenAI_gets_a_strict_json_schema_and_a_bearer_key()
    {
        var (outcome, server, log) = await RunAsync("openai", Streamed("""{"title":"Title","body":"Line one\n\nLine two"}"""), model: "gpt-5");
        Assert.True(outcome.Ok, outcome.Error);
        Assert.Equal(("Title", "Line one\n\nLine two"), (outcome.Title, outcome.Body));
        var r = server.Last;
        Assert.Equal(("POST", "/v1/chat/completions"), (r.Method, r.PathAndQuery));
        Assert.Equal($"Bearer {Key}", r.Headers["authorization"]);
        var j = r.Json;
        Assert.Equal("gpt-5", j.GetProperty("model").GetString());
        Assert.True(j.GetProperty("stream").GetBoolean());
        var rf = j.GetProperty("response_format");
        Assert.Equal("json_schema", rf.GetProperty("type").GetString());
        Assert.True(rf.GetProperty("json_schema").GetProperty("strict").GetBoolean());
        Assert.Equal("translation", rf.GetProperty("json_schema").GetProperty("name").GetString());
        Assert.Equal(["title", "body"], rf.GetProperty("json_schema").GetProperty("schema").GetProperty("required").EnumerateArray().Select(x => x.GetString()));
        var messages = j.GetProperty("messages");
        Assert.Equal(["system", "user"], messages.EnumerateArray().Select(m => m.GetProperty("role").GetString()));
        Assert.Equal(TranslationRules.SystemPrompt, messages[0].GetProperty("content").GetString());
        Assert.False(j.TryGetProperty("max_tokens", out _));
        Assert.DoesNotContain(log.Lines, l => l.Contains(Key));
    }

    [Theory]
    [InlineData("deepseek", "deepseek-chat", 8192)]
    [InlineData("deepseek", "deepseek-reasoner", null)]
    [InlineData("glm", "glm-4.6", null)]
    public async Task DeepSeek_and_GLM_get_json_object_with_the_shape_in_the_prompt(string provider, string model, int? maxTokens)
    {
        var (outcome, server, _) = await RunAsync(provider, Streamed("""{"title":"T","body":"B"}"""), model: model);
        Assert.True(outcome.Ok, outcome.Error);
        var j = server.Last.Json;
        Assert.Equal("json_object", j.GetProperty("response_format").GetProperty("type").GetString());
        Assert.False(j.GetProperty("response_format").TryGetProperty("json_schema", out _));
        var system = j.GetProperty("messages")[0].GetProperty("content").GetString()!;
        Assert.StartsWith(TranslationRules.SystemPrompt, system);
        Assert.Contains("JSON object", system);
        Assert.Contains("\"title\"", system);
        Assert.Equal(maxTokens, j.TryGetProperty("max_tokens", out var mt) ? mt.GetInt32() : null);
    }

    [Fact]
    public async Task Reasoning_is_not_the_answer_and_a_fence_or_think_block_is_tolerated()
    {
        var (outcome, _, _) = await RunAsync("deepseek", (_, res) => StandIn.Sse(res, [
            new { choices = new[] { new { index = 0, delta = new { reasoning_content = "Let me think {\"title\":\"no\"}" } } } },
            Chunk("<think>hm</think>\n```json\n{\"title\":\"T\",\"body\":\"B\"}\n```"),
            Chunk(finish: "stop"),
        ]));
        Assert.True(outcome.Ok, outcome.Error);
        Assert.Equal(("T", "B"), (outcome.Title, outcome.Body));
    }

    [Fact]
    public async Task A_server_that_does_not_stream_answers_with_the_whole_completion()
    {
        var (outcome, _, _) = await RunAsync("openai_compatible", (_, res) => StandIn.Json(res, 200, new
        {
            choices = new[] { new { index = 0, message = new { role = "assistant", content = """{"title":"Whole","body":"Reply"}""" }, finish_reason = "stop" } },
        }), key: null);
        Assert.True(outcome.Ok, outcome.Error);
        Assert.Equal("Whole", outcome.Title);
    }

    [Theory]
    [InlineData("length", "translate.too_long")]
    [InlineData("content_filter", "translate.refused")]
    [InlineData("sensitive", "translate.refused")]
    [InlineData("tool_calls", "llm.error")]
    public async Task The_finish_reason_is_checked_before_parsing(string finish, string code)
    {
        var (outcome, _, _) = await RunAsync("openai", Streamed("""{"title":"T","body":"B"}""", finish));
        Assert.Equal(code, outcome.Error);
    }

    [Fact]
    public async Task A_refusal_is_reported_as_one()
    {
        var (outcome, _, _) = await RunAsync("openai", (_, res) => StandIn.Sse(res, [Chunk(refusal: "I can't help with that."), Chunk(finish: "stop")]));
        Assert.Equal("translate.refused", outcome.Error);
    }

    [Theory]
    [InlineData("Sure! Here is the translation: Title / Body")]
    [InlineData("""{"title":"T"}""")]
    [InlineData("""{"title":"T","body":"B" """)]
    public async Task A_reply_that_is_not_the_shape_is_invalid(string text)
        => Assert.Equal("translate.invalid", (await RunAsync("deepseek", Streamed(text))).Outcome.Error);

    [Theory]
    [InlineData(401, "llm.auth")]
    [InlineData(403, "llm.auth")]
    [InlineData(404, "llm.model")]
    [InlineData(402, "llm.quota")]
    [InlineData(400, "llm.error")]
    public async Task Http_errors_map_to_codes_without_the_provider_words(int status, string code)
    {
        var (outcome, _, log) = await RunAsync("openai", Error(status));
        Assert.Equal(code, outcome.Error);
        Assert.False(outcome.RetryLater);
        Assert.All(log.Lines, l => Assert.DoesNotContain(Key, l));
        Assert.All(log.Lines, l => Assert.DoesNotContain("Incorrect", l));
    }

    [Theory]
    [InlineData(429)]
    [InlineData(500)]
    [InlineData(503)]
    public async Task Rate_limits_and_overload_stay_pending(int status)
    {
        var (outcome, _, _) = await RunAsync("deepseek", Error(status, new { message = "busy", type = "rate_limit_exceeded" }));
        Assert.True(outcome.RetryLater);
        Assert.Null(outcome.Error);
    }

    [Fact]
    public async Task Provider_error_codes_are_read()
    {
        Assert.Equal("llm.quota", (await RunAsync("openai", Error(429, new { message = "quota", type = "insufficient_quota", code = "insufficient_quota" }))).Outcome.Error);
        Assert.Equal("llm.model", (await RunAsync("glm", Error(400, new { code = "1211", message = "模型不存在" }))).Outcome.Error);
        Assert.Equal("llm.quota", (await RunAsync("glm", Error(429, new { code = "1113", message = "余额不足" }))).Outcome.Error);
        Assert.Equal("translate.refused", (await RunAsync("glm", Error(400, new { code = "1301", message = "敏感内容" }))).Outcome.Error);
        Assert.Equal("llm.model", (await RunAsync("deepseek", Error(400, new { message = "Model Not Exist", type = "invalid_request_error" }))).Outcome.Error);
    }

    [Fact]
    public async Task A_self_hosted_server_falls_back_from_json_schema_to_json_object_and_remembers()
    {
        var log = new ListLogger<OpenAiChatTranslator>();
        var translator = new OpenAiChatTranslator(new TestHttpFactory(), log);
        Func<StandIn.Request, StandIn.Response, Task> answer = (req, res) =>
            req.Json.GetProperty("response_format").GetProperty("type").GetString() == "json_schema"
                ? StandIn.Json(res, 400, new { error = new { message = "response_format json_schema is not supported", type = "BadRequestError" } })
                : Streamed("""{"title":"T","body":"B"}""")(req, res);

        var (outcome, server, _) = await RunAsync("openai_compatible", answer, key: null, translator: translator, log: log);
        Assert.True(outcome.Ok, outcome.Error);
        Assert.Equal(["json_schema", "json_object"], server.Requests.Select(r => r.Json.GetProperty("response_format").GetProperty("type").GetString()));
        Assert.All(server.Requests, r => Assert.False(r.Headers.ContainsKey("authorization")));
        Assert.Equal(ChatJsonMode.Object, translator.KnownMode(server.Url + "/v1"));
        Assert.Contains("JSON object", server.Last.Json.GetProperty("messages")[0].GetProperty("content").GetString());
    }

    [Fact]
    public async Task A_remembered_format_is_used_first_for_that_address()
    {
        var translator = new OpenAiChatTranslator(new TestHttpFactory(), NullLogger<OpenAiChatTranslator>.Instance);
        var server = new StandIn((req, res) =>
            req.Json.TryGetProperty("response_format", out var rf) && rf.GetProperty("type").GetString() == "json_schema"
                ? StandIn.Json(res, 400, new { error = "unsupported" })
                : Streamed("""{"title":"T","body":"B"}""")(req, res));
        await using (server)
        {
            var target = new LlmTarget("openai_compatible", "local", "k", server.Url);
            Assert.True((await translator.TranslateAsync(target, "ko", "en", "제목", "본문", CancellationToken.None)).Ok);
            Assert.Equal(2, server.Requests.Count);
            Assert.True((await translator.TranslateAsync(target, "ko", "en", "제목", "본문", CancellationToken.None)).Ok);
            Assert.Equal(3, server.Requests.Count);
            Assert.Equal("json_object", server.Last.Json.GetProperty("response_format").GetProperty("type").GetString());
            Assert.Equal("Bearer k", server.Last.Headers["authorization"]);
        }
    }

    [Fact]
    public async Task Without_any_response_format_the_reply_is_checked_as_text()
    {
        var translator = new OpenAiChatTranslator(new TestHttpFactory(), NullLogger<OpenAiChatTranslator>.Instance);
        var (outcome, server, _) = await RunAsync("openai_compatible", (req, res) =>
            req.Json.TryGetProperty("response_format", out _)
                ? StandIn.Json(res, 422, new { detail = "unknown field" })
                : Streamed("Here you go:\n{\"title\":\"T\",\"body\":\"B\"}")(req, res), translator: translator);
        Assert.True(outcome.Ok, outcome.Error);
        Assert.Equal(3, server.Requests.Count);
        Assert.Equal(ChatJsonMode.Text, translator.KnownMode(server.Url + "/v1"));
    }

    [Fact]
    public async Task Known_providers_do_not_fall_back()
    {
        var (outcome, server, _) = await RunAsync("openai", Error(400, new { message = "bad", type = "invalid_request_error" }));
        Assert.Equal("llm.error", outcome.Error);
        Assert.Single(server.Requests);
    }

    [Fact]
    public async Task OpenAI_models_are_listed_without_the_ones_that_cannot_chat()
    {
        var server = new StandIn((req, res) => StandIn.Json(res, 200, new
        {
            @object = "list",
            data = new object[]
            {
                new { id = "gpt-5", @object = "model" }, new { id = "text-embedding-3-large", @object = "model" },
                new { id = "gpt-4.1", @object = "model" }, new { id = "whisper-1", @object = "model" }, new { id = "dall-e-3", @object = "model" },
            },
        }));
        await using (server)
        {
            var list = await new OpenAiChatTranslator(new TestHttpFactory(), NullLogger<OpenAiChatTranslator>.Instance)
                .ListModelsAsync("openai", server.Url + "/v1", Key, CancellationToken.None);
            Assert.Null(list.Error);
            Assert.Equal(["gpt-4.1", "gpt-5"], list.Models.Select(m => m.Id));
            Assert.Equal(("GET", "/v1/models", $"Bearer {Key}"), (server.Last.Method, server.Last.PathAndQuery, server.Last.Headers["authorization"]));
        }
    }

    [Theory]
    [InlineData(401, "llm.auth")]
    [InlineData(404, "llm.models_unavailable")]
    [InlineData(500, "llm.models_unavailable")]
    [InlineData(429, "llm.rate_limited")]
    public async Task Model_list_errors(int status, string code)
    {
        var server = new StandIn((_, res) => StandIn.Json(res, status, new { error = new { message = $"bad key {Key}" } }));
        await using (server)
        {
            var list = await new OpenAiChatTranslator(new TestHttpFactory(), NullLogger<OpenAiChatTranslator>.Instance)
                .ListModelsAsync("glm", server.Url, Key, CancellationToken.None);
            Assert.Equal(code, list.Error);
            Assert.Empty(list.Models);
        }
    }

    [Fact]
    public async Task A_model_list_that_is_not_json_is_unavailable()
    {
        var server = new StandIn((_, res) => StandIn.Json(res, 200, "<html>not here</html>"));
        await using (server)
        {
            var list = await new OpenAiChatTranslator(new TestHttpFactory(), NullLogger<OpenAiChatTranslator>.Instance)
                .ListModelsAsync("openai_compatible", server.Url, null, CancellationToken.None);
            Assert.Equal("llm.models_unavailable", list.Error);
        }
    }

    [Fact]
    public async Task An_unreachable_server_is_an_error_not_a_hang()
    {
        var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        var port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();
        var t = new OpenAiChatTranslator(new TestHttpFactory(), NullLogger<OpenAiChatTranslator>.Instance);
        var outcome = await t.TranslateAsync(new LlmTarget("openai_compatible", "m", null, $"http://127.0.0.1:{port}"), "ko", "en", null, "본문", CancellationToken.None);
        Assert.Equal("llm.error", outcome.Error);
        Assert.Equal("llm.models_unavailable", (await t.ListModelsAsync("openai_compatible", $"http://127.0.0.1:{port}", null, CancellationToken.None)).Error);
    }
}

/// <summary>Google Gemini against a local stand-in for generateContent.</summary>
[Collection(StandIn.Collection)]
public class GeminiTranslatorTests
{
    private const string Key = "AIza-test-secret";

    private static object Response(string? text = null, string? finish = null, bool thought = false) => new
    {
        candidates = new[]
        {
            new { content = new { role = "model", parts = text is null ? Array.Empty<object>() : new object[] { new { text, thought } } }, finishReason = finish },
        },
    };

    private static async Task<(TranslationOutcome Outcome, StandIn Server)> RunAsync(Func<StandIn.Request, StandIn.Response, Task> answer,
        string model = "gemini-2.5-pro", string? title = "제목")
    {
        var server = new StandIn(answer);
        await using (server)
        {
            var outcome = await new GeminiTranslator(new TestHttpFactory(), NullLogger<GeminiTranslator>.Instance)
                .TranslateAsync(new LlmTarget("gemini", model, Key, server.Url + "/v1beta"), "ko", "en", title, "본문", CancellationToken.None);
            return (outcome, server);
        }
    }

    [Fact]
    public async Task The_request_has_a_response_schema_and_the_key_in_a_header()
    {
        var (outcome, server) = await RunAsync((_, res) => StandIn.Sse(res, [
            Response("thinking about it", thought: true),
            Response("""{"title":"Ti"""),
            Response("""tle","body":"Body"}""", "STOP"),
        ], done: false));
        Assert.True(outcome.Ok, outcome.Error);
        Assert.Equal(("Title", "Body"), (outcome.Title, outcome.Body));
        var r = server.Last;
        Assert.Equal("/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse", r.PathAndQuery);
        Assert.Equal(Key, r.Headers["x-goog-api-key"]);
        Assert.DoesNotContain(Key, r.PathAndQuery);
        Assert.False(r.Headers.ContainsKey("authorization"));
        var j = r.Json;
        var cfg = j.GetProperty("generationConfig");
        Assert.Equal("application/json", cfg.GetProperty("responseMimeType").GetString());
        Assert.Equal("OBJECT", cfg.GetProperty("responseSchema").GetProperty("type").GetString());
        Assert.True(cfg.GetProperty("responseSchema").GetProperty("properties").GetProperty("title").GetProperty("nullable").GetBoolean());
        Assert.Equal(TranslationRules.SystemPrompt, j.GetProperty("systemInstruction").GetProperty("parts")[0].GetProperty("text").GetString());
        Assert.Equal("user", j.GetProperty("contents")[0].GetProperty("role").GetString());
    }

    [Fact]
    public async Task A_models_prefix_is_not_doubled()
        => Assert.EndsWith("/models/gemini-x:streamGenerateContent?alt=sse",
            (await RunAsync((_, res) => StandIn.Sse(res, [Response("""{"title":"T","body":"B"}""", "STOP")], false), model: "models/gemini-x")).Server.Last.PathAndQuery);

    [Theory]
    [InlineData("MAX_TOKENS", "translate.too_long")]
    [InlineData("SAFETY", "translate.refused")]
    [InlineData("RECITATION", "translate.refused")]
    [InlineData("PROHIBITED_CONTENT", "translate.refused")]
    [InlineData("OTHER", "llm.error")]
    public async Task The_finish_reason_is_checked(string finish, string code)
        => Assert.Equal(code, (await RunAsync((_, res) => StandIn.Sse(res, [Response("""{"title":"T","body":"B"}""", finish)], false))).Outcome.Error);

    [Fact]
    public async Task A_blocked_prompt_is_refused()
        => Assert.Equal("translate.refused", (await RunAsync((_, res) =>
            StandIn.Sse(res, [new { promptFeedback = new { blockReason = "SAFETY" } }], false))).Outcome.Error);

    [Fact]
    public async Task A_non_streamed_array_answer_is_read()
    {
        var (outcome, _) = await RunAsync((_, res) => StandIn.Json(res, 200, new[] { Response("""{"title":null,"body":"B"}""", "STOP") }), title: null);
        Assert.True(outcome.Ok, outcome.Error);
        Assert.Null(outcome.Title);
    }

    [Fact]
    public async Task Invalid_json_is_invalid()
        => Assert.Equal("translate.invalid", (await RunAsync((_, res) => StandIn.Sse(res, [Response("Body only", "STOP")], false))).Outcome.Error);

    [Theory]
    [InlineData(400, "INVALID_ARGUMENT", "API_KEY_INVALID", "llm.auth", false)]
    [InlineData(403, "PERMISSION_DENIED", null, "llm.auth", false)]
    [InlineData(404, "NOT_FOUND", null, "llm.model", false)]
    [InlineData(400, "INVALID_ARGUMENT", null, "llm.error", false)]
    [InlineData(429, "RESOURCE_EXHAUSTED", null, null, true)]
    [InlineData(503, "UNAVAILABLE", null, null, true)]
    public async Task Http_errors_map_to_codes(int status, string grpc, string? reason, string? code, bool later)
    {
        var (outcome, _) = await RunAsync((_, res) => StandIn.Json(res, status, new
        {
            error = new
            {
                code = status, message = $"API key not valid: {Key}", status = grpc,
                details = reason is null ? Array.Empty<object>() : new object[] { new { reason } },
            },
        }));
        Assert.Equal(code, outcome.Error);
        Assert.Equal(later, outcome.RetryLater);
    }

    [Fact]
    public async Task Models_that_generate_content_are_listed_across_pages()
    {
        var server = new StandIn((req, res) => StandIn.Json(res, 200, req.PathAndQuery.Contains("pageToken=p2")
            ? new
            {
                models = new object[] { new { name = "models/gemini-2.5-flash", displayName = "Gemini 2.5 Flash", supportedGenerationMethods = new[] { "generateContent" } } },
                nextPageToken = "",
            }
            : new
            {
                models = new object[]
                {
                    new { name = "models/gemini-2.5-pro", displayName = "Gemini 2.5 Pro", supportedGenerationMethods = new[] { "generateContent", "countTokens" } },
                    new { name = "models/text-embedding-004", displayName = "Embedding", supportedGenerationMethods = new[] { "embedContent" } },
                },
                nextPageToken = "p2",
            }));
        await using (server)
        {
            var list = await new GeminiTranslator(new TestHttpFactory(), NullLogger<GeminiTranslator>.Instance)
                .ListModelsAsync(server.Url + "/v1beta", Key, CancellationToken.None);
            Assert.Null(list.Error);
            Assert.Equal([new LlmModel("gemini-2.5-flash", "Gemini 2.5 Flash"), new LlmModel("gemini-2.5-pro", "Gemini 2.5 Pro")], list.Models);
            Assert.All(server.Requests, r => Assert.Equal(Key, r.Headers["x-goog-api-key"]));
            Assert.All(server.Requests, r => Assert.StartsWith("/v1beta/models?pageSize=", r.PathAndQuery));
        }
    }

    [Fact]
    public async Task A_rejected_key_lists_nothing()
    {
        var server = new StandIn((_, res) => StandIn.Json(res, 400, new
        {
            error = new { code = 400, message = "API key not valid.", status = "INVALID_ARGUMENT", details = new[] { new { reason = "API_KEY_INVALID" } } },
        }));
        await using (server)
            Assert.Equal("llm.auth", (await new GeminiTranslator(new TestHttpFactory(), NullLogger<GeminiTranslator>.Instance)
                .ListModelsAsync(server.Url, Key, CancellationToken.None)).Error);
    }
}

/// <summary>Anthropic's model list through the SDK, against a stand-in.</summary>
[Collection(StandIn.Collection)]
public class ClaudeModelListTests
{
    [Fact]
    public async Task Models_are_listed_with_their_names()
    {
        var server = new StandIn((req, res) => StandIn.Json(res, 200, new
        {
            data = new object[]
            {
                new { type = "model", id = "claude-opus-5-5", display_name = "Claude Opus 5.5", created_at = "2026-11-01T00:00:00Z" },
                new { type = "model", id = "claude-haiku-5-5", display_name = "Claude Haiku 5.5", created_at = "2026-10-01T00:00:00Z" },
            },
            has_more = false, first_id = "claude-opus-5-5", last_id = "claude-haiku-5-5",
        }));
        await using (server)
        {
            var list = await new ClaudeTranslator(NullLogger<ClaudeTranslator>.Instance) { BaseUrl = server.Url }
                .ListModelsAsync("sk-ant-test", CancellationToken.None);
            Assert.Null(list.Error);
            Assert.Equal(["claude-opus-5-5", "claude-haiku-5-5"], list.Models.Select(m => m.Id));
            Assert.Equal("Claude Opus 5.5", list.Models[0].Name);
            Assert.StartsWith("/v1/models", server.Last.PathAndQuery);
        }
    }

    [Fact]
    public async Task A_rejected_key_is_an_auth_error()
    {
        var server = new StandIn((_, res) => StandIn.Json(res, 401, new { type = "error", error = new { type = "authentication_error", message = "invalid x-api-key" } }));
        await using (server)
            Assert.Equal("llm.auth", (await new ClaudeTranslator(NullLogger<ClaudeTranslator>.Instance) { BaseUrl = server.Url }
                .ListModelsAsync("sk-ant-test", CancellationToken.None)).Error);
    }
}
