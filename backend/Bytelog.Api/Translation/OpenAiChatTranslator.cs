using System.Collections.Concurrent;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Bytelog.Api.Translation;

/// <summary>How the reply is held to the <c>{ title, body }</c> shape.</summary>
public enum ChatJsonMode
{
    /// <summary><c>response_format: json_schema</c> (strict): the server enforces the schema.</summary>
    Schema,
    /// <summary><c>response_format: json_object</c>: valid JSON; the shape is described in the prompt.</summary>
    Object,
    /// <summary>No response_format: the shape is described in the prompt and the reply checked.</summary>
    Text,
}

/// <summary>
/// Translates with an OpenAI-style Chat Completions API: OpenAI, DeepSeek, GLM (Zhipu) and any
/// OpenAI-compatible server. One streamed call per target language.
/// </summary>
public sealed class OpenAiChatTranslator(IHttpClientFactory http, ILogger<OpenAiChatTranslator> log)
{
    /// <summary>For a self-hosted server: the output format that worked last, per address, for this process.</summary>
    private readonly ConcurrentDictionary<string, ChatJsonMode> _modes = new();

    /// <summary>What a provider is asked for, in order of preference.</summary>
    public static ChatJsonMode[] ModesFor(string provider) => provider switch
    {
        LlmProviders.OpenAi => [ChatJsonMode.Schema],
        LlmProviders.DeepSeek or LlmProviders.Glm => [ChatJsonMode.Object],
        _ => [ChatJsonMode.Schema, ChatJsonMode.Object, ChatJsonMode.Text],
    };

    internal ChatJsonMode? KnownMode(string baseUrl) => _modes.TryGetValue(baseUrl, out var m) ? m : null;

    /// <summary>The shape, said in words, for the modes the server doesn't hold to a schema.</summary>
    public const string ShapeNote = """

        Reply with only a JSON object of exactly this form and nothing else (no code fence, no other text):
        {"title": <the translated title as a string, or null if the title is null>, "body": <the translated body as a string>}
        """;

    /// <summary>The request body. Internal for tests.</summary>
    internal static JsonObject RequestBody(LlmTarget t, ChatJsonMode mode, string from, string to, string? title, string body)
    {
        var o = new JsonObject
        {
            ["model"] = t.Model,
            ["messages"] = new JsonArray(
                new JsonObject { ["role"] = "system", ["content"] = TranslationRules.SystemPrompt + (mode == ChatJsonMode.Schema ? "" : ShapeNote) },
                new JsonObject { ["role"] = "user", ["content"] = TranslationRules.UserMessage(from, to, title, body) }),
            ["stream"] = true,
        };
        if (mode == ChatJsonMode.Schema)
            o["response_format"] = new JsonObject
            {
                ["type"] = "json_schema",
                ["json_schema"] = new JsonObject
                {
                    ["name"] = "translation",
                    ["strict"] = true,
                    ["schema"] = JsonSerializer.SerializeToNode(TranslationRules.Schema()),
                },
            };
        else if (mode == ChatJsonMode.Object)
            o["response_format"] = new JsonObject { ["type"] = "json_object" };
        // DeepSeek's chat model stops at 4K tokens unless asked for more (8K is its most); its reasoner allows 32K by default.
        if (t.Provider == LlmProviders.DeepSeek && !t.Model.Contains("reasoner", StringComparison.OrdinalIgnoreCase))
            o["max_tokens"] = 8192;
        return o;
    }

    public async Task<TranslationOutcome> TranslateAsync(LlmTarget t, string from, string to, string? title, string body, CancellationToken ct)
    {
        var baseUrl = t.BaseUrl ?? throw new ArgumentException("No API root.", nameof(t));
        var modes = ModesFor(t.Provider);
        if (t.Provider == LlmProviders.OpenAiCompatible && KnownMode(baseUrl) is { } known)
            modes = modes.SkipWhile(m => m != known).ToArray();

        for (var i = 0; i < modes.Length; i++)
        {
            var (outcome, accepted, rejected) = await CallAsync(t, baseUrl, modes[i], from, to, title, body, ct);
            // A server of unknown abilities that refuses the format gets the next, plainer one.
            if (rejected && t.Provider == LlmProviders.OpenAiCompatible && i < modes.Length - 1) continue;
            if (accepted && t.Provider == LlmProviders.OpenAiCompatible) _modes[baseUrl] = modes[i];
            return outcome;
        }
        return TranslationOutcome.Fail("llm.error");
    }

    /// <returns>The outcome; whether the server took the request (200); whether it refused it as a bad request.</returns>
    private async Task<(TranslationOutcome Outcome, bool Accepted, bool Rejected)> CallAsync(
        LlmTarget t, string baseUrl, ChatJsonMode mode, string from, string to, string? title, string body, CancellationToken ct)
    {
        using var overall = CancellationTokenSource.CreateLinkedTokenSource(ct);
        overall.CancelAfter(LlmHttp.TotalTimeout);
        using var idle = CancellationTokenSource.CreateLinkedTokenSource(overall.Token);
        idle.CancelAfter(LlmHttp.IdleTimeout);

        using var req = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}/chat/completions")
        {
            Content = new StringContent(RequestBody(t, mode, from, to, title, body).ToJsonString(), Encoding.UTF8, "application/json"),
        };
        if (!string.IsNullOrEmpty(t.ApiKey)) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", t.ApiKey);
        req.Headers.Accept.ParseAdd("text/event-stream");
        req.Headers.Accept.ParseAdd("application/json");

        try
        {
            using var res = await http.CreateClient(LlmHttp.ClientName).SendAsync(req, HttpCompletionOption.ResponseHeadersRead, idle.Token);
            if (!res.IsSuccessStatusCode)
            {
                var status = (int)res.StatusCode;
                var (failed, rejected) = LlmHttp.FromStatus(status, LlmHttp.ParseError(await LlmHttp.ReadErrorBodyAsync(res, idle.Token)));
                log.LogWarning("Translation call to {Provider} answered {Status}", t.Provider, status);
                return (failed, false, rejected && mode != ChatJsonMode.Text);
            }

            var reply = new Reply();
            await using var stream = await res.Content.ReadAsStreamAsync(idle.Token);
            if (LlmHttp.IsEventStream(res))
            {
                await foreach (var data in LlmHttp.ReadSseAsync(stream, idle, idle.Token))
                {
                    if (data == "[DONE]") break;
                    using var chunk = JsonDocument.Parse(data);
                    if (reply.Read(chunk.RootElement, streamed: true) is { } stop) return (stop, true, false);
                }
            }
            else
            {
                // A server that doesn't stream answers with the whole completion.
                using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: idle.Token);
                if (reply.Read(doc.RootElement, streamed: false) is { } stop) return (stop, true, false);
            }
            return (reply.Finish(t.Provider, title, body, log), true, false);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            log.LogWarning("Translation call to {Provider} timed out", t.Provider);
            return (TranslationOutcome.Fail("llm.error"), false, false);
        }
        catch (Exception e) when (e is HttpRequestException or IOException or JsonException)
        {
            log.LogWarning("Translation call to {Provider} failed: {Type}", t.Provider, e.GetType().Name);
            return (TranslationOutcome.Fail("llm.error"), false, false);
        }
    }

    /// <summary>The reply as it comes in: text, a refusal, the finish reason.</summary>
    private sealed class Reply
    {
        private readonly StringBuilder _text = new();
        private bool _refused;
        private string? _finish;

        /// <summary>Takes one chunk (or the whole completion); returns an outcome if it ends the call early.</summary>
        public TranslationOutcome? Read(JsonElement root, bool streamed)
        {
            if (root.ValueKind != JsonValueKind.Object) return null;
            if (root.TryGetProperty("error", out _))
            {
                var e = LlmHttp.ParseError(root);
                return e.Busy ? TranslationOutcome.Later : LlmHttp.FromStatus(0, e).Outcome;
            }
            if (!root.TryGetProperty("choices", out var choices) || choices.ValueKind != JsonValueKind.Array || choices.GetArrayLength() == 0)
                return null;
            var c = choices[0];
            if (c.TryGetProperty(streamed ? "delta" : "message", out var m) && m.ValueKind == JsonValueKind.Object)
            {
                // Reasoning models (DeepSeek, GLM) stream their thinking as reasoning_content: not the answer.
                if (m.TryGetProperty("content", out var content) && content.ValueKind == JsonValueKind.String) _text.Append(content.GetString());
                if (m.TryGetProperty("refusal", out var refusal) && refusal.ValueKind == JsonValueKind.String && refusal.GetString()!.Length > 0)
                    _refused = true;
            }
            if (c.TryGetProperty("finish_reason", out var f) && f.ValueKind == JsonValueKind.String) _finish = f.GetString();
            return null;
        }

        public TranslationOutcome Finish(string provider, string? title, string body, ILogger log)
        {
            if (_refused) return TranslationOutcome.Fail("translate.refused");
            switch (_finish)
            {
                case "stop" or "eos" or null: return LlmHttp.Parse(_text.ToString(), title, body);
                case "length": return TranslationOutcome.Fail("translate.too_long");
                case "content_filter" or "sensitive": return TranslationOutcome.Fail("translate.refused");
                case "insufficient_system_resource": return TranslationOutcome.Later;   // DeepSeek: cut off for lack of capacity
                default:
                    log.LogWarning("Translation by {Provider} stopped with {FinishReason}", provider, _finish);
                    return TranslationOutcome.Fail("llm.error");
            }
        }
    }

    /// <summary>Model ids OpenAI lists that cannot chat (embeddings, speech, images, moderation…).</summary>
    private static readonly string[] OpenAiNonChat =
        ["embedding", "tts", "whisper", "dall-e", "davinci", "babbage", "moderation", "transcribe", "realtime", "audio", "image", "sora", "search"];

    public async Task<LlmModelList> ListModelsAsync(string provider, string baseUrl, string? apiKey, CancellationToken ct)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(LlmHttp.ListTimeout);
        using var req = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}/models");
        if (!string.IsNullOrEmpty(apiKey)) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
        try
        {
            using var res = await http.CreateClient(LlmHttp.ClientName).SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token);
            if (!res.IsSuccessStatusCode)
            {
                log.LogInformation("Model list from {Provider} answered {Status}", provider, (int)res.StatusCode);
                return LlmModelList.Fail(LlmHttp.ListError((int)res.StatusCode, LlmHttp.ParseError(await LlmHttp.ReadErrorBodyAsync(res, cts.Token))));
            }
            await using var stream = await res.Content.ReadAsStreamAsync(cts.Token);
            using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: cts.Token);
            if (!doc.RootElement.TryGetProperty("data", out var data) || data.ValueKind != JsonValueKind.Array)
                return LlmModelList.Fail("llm.models_unavailable");
            var models = data.EnumerateArray()
                .Where(m => m.ValueKind == JsonValueKind.Object && m.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String)
                .Select(m => new LlmModel(m.GetProperty("id").GetString()!,
                    m.TryGetProperty("name", out var n) && n.ValueKind == JsonValueKind.String ? n.GetString() : null))
                .Where(m => LlmProviders.IsModelId(m.Id))
                .Where(m => provider != LlmProviders.OpenAi || !OpenAiNonChat.Any(x => m.Id.Contains(x, StringComparison.OrdinalIgnoreCase)))
                .DistinctBy(m => m.Id)
                .OrderBy(m => m.Id, StringComparer.Ordinal)
                .ToList();
            return new LlmModelList(models);
        }
        catch (Exception e) when (e is HttpRequestException or IOException or JsonException or OperationCanceledException && !ct.IsCancellationRequested)
        {
            log.LogInformation("Model list from {Provider} failed: {Type}", provider, e.GetType().Name);
            return LlmModelList.Fail("llm.models_unavailable");
        }
    }
}
