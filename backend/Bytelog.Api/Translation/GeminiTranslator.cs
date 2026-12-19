using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Bytelog.Api.Translation;

/// <summary>
/// Translates with the Google Gemini API (generateContent, streamed), the reply held to a response
/// schema. The key goes in the <c>x-goog-api-key</c> header, never in the URL.
/// </summary>
public sealed class GeminiTranslator(IHttpClientFactory http, ILogger<GeminiTranslator> log)
{
    /// <summary>Gemini's schema dialect (OpenAPI subset) for <c>{ title: string | null, body: string }</c>.</summary>
    internal static JsonObject ResponseSchema() => new()
    {
        ["type"] = "OBJECT",
        ["properties"] = new JsonObject
        {
            ["title"] = new JsonObject { ["type"] = "STRING", ["nullable"] = true },
            ["body"] = new JsonObject { ["type"] = "STRING" },
        },
        ["required"] = new JsonArray("title", "body"),
        ["propertyOrdering"] = new JsonArray("title", "body"),
    };

    internal static JsonObject RequestBody(string from, string to, string? title, string body) => new()
    {
        ["systemInstruction"] = new JsonObject { ["parts"] = new JsonArray(new JsonObject { ["text"] = TranslationRules.SystemPrompt }) },
        ["contents"] = new JsonArray(new JsonObject
        {
            ["role"] = "user",
            ["parts"] = new JsonArray(new JsonObject { ["text"] = TranslationRules.UserMessage(from, to, title, body) }),
        }),
        ["generationConfig"] = new JsonObject
        {
            ["responseMimeType"] = "application/json",
            ["responseSchema"] = ResponseSchema(),
        },
    };

    /// <summary>"models/gemini-x" and "gemini-x" name the same model.</summary>
    internal static string ModelPath(string model) =>
        Uri.EscapeDataString(model.StartsWith("models/", StringComparison.Ordinal) ? model["models/".Length..] : model);

    private static readonly string[] Blocked = ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY"];

    public async Task<TranslationOutcome> TranslateAsync(LlmTarget t, string from, string to, string? title, string body, CancellationToken ct)
    {
        using var overall = CancellationTokenSource.CreateLinkedTokenSource(ct);
        overall.CancelAfter(LlmHttp.TotalTimeout);
        using var idle = CancellationTokenSource.CreateLinkedTokenSource(overall.Token);
        idle.CancelAfter(LlmHttp.IdleTimeout);

        using var req = new HttpRequestMessage(HttpMethod.Post, $"{t.BaseUrl}/models/{ModelPath(t.Model)}:streamGenerateContent?alt=sse")
        {
            Content = new StringContent(RequestBody(from, to, title, body).ToJsonString(), Encoding.UTF8, "application/json"),
        };
        req.Headers.Add("x-goog-api-key", t.ApiKey);

        var text = new StringBuilder();
        string? finish = null;
        try
        {
            using var res = await http.CreateClient(LlmHttp.ClientName).SendAsync(req, HttpCompletionOption.ResponseHeadersRead, idle.Token);
            if (!res.IsSuccessStatusCode)
            {
                var status = (int)res.StatusCode;
                log.LogWarning("Translation call to {Provider} answered {Status}", t.Provider, status);
                return LlmHttp.FromStatus(status, LlmHttp.ParseError(await LlmHttp.ReadErrorBodyAsync(res, idle.Token))).Outcome;
            }
            await using var stream = await res.Content.ReadAsStreamAsync(idle.Token);
            if (LlmHttp.IsEventStream(res))
            {
                await foreach (var data in LlmHttp.ReadSseAsync(stream, idle, idle.Token))
                {
                    using var chunk = JsonDocument.Parse(data);
                    if (Read(chunk.RootElement, text, ref finish) is { } stop) return stop;
                }
            }
            else
            {
                // Without alt=sse the stream is one JSON array of responses; a plain call answers one.
                using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: idle.Token);
                var parts = doc.RootElement.ValueKind == JsonValueKind.Array ? doc.RootElement.EnumerateArray().ToArray() : [doc.RootElement];
                foreach (var p in parts)
                    if (Read(p, text, ref finish) is { } stop) return stop;
            }
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            log.LogWarning("Translation call to {Provider} timed out", t.Provider);
            return TranslationOutcome.Fail("llm.error");
        }
        catch (Exception e) when (e is HttpRequestException or IOException or JsonException)
        {
            log.LogWarning("Translation call to {Provider} failed: {Type}", t.Provider, e.GetType().Name);
            return TranslationOutcome.Fail("llm.error");
        }

        switch (finish)
        {
            case "STOP" or null: return LlmHttp.Parse(text.ToString(), title, body);
            case "MAX_TOKENS": return TranslationOutcome.Fail("translate.too_long");
            case var f when Blocked.Contains(f): return TranslationOutcome.Fail("translate.refused");
            default:
                log.LogWarning("Translation by {Provider} stopped with {FinishReason}", t.Provider, finish);
                return TranslationOutcome.Fail("llm.error");
        }
    }

    /// <summary>One GenerateContentResponse: appends its text (not thoughts), notes the finish reason; an outcome if it ends the call.</summary>
    private static TranslationOutcome? Read(JsonElement r, StringBuilder text, ref string? finish)
    {
        if (r.ValueKind != JsonValueKind.Object) return null;
        if (r.TryGetProperty("error", out _))
        {
            var e = LlmHttp.ParseError(r);
            return e.Busy ? TranslationOutcome.Later : LlmHttp.FromStatus(0, e).Outcome;
        }
        if (r.TryGetProperty("promptFeedback", out var fb) && fb.ValueKind == JsonValueKind.Object
            && fb.TryGetProperty("blockReason", out var block) && block.ValueKind == JsonValueKind.String)
            return TranslationOutcome.Fail("translate.refused");
        if (!r.TryGetProperty("candidates", out var cs) || cs.ValueKind != JsonValueKind.Array || cs.GetArrayLength() == 0) return null;
        var c = cs[0];
        if (c.TryGetProperty("content", out var content) && content.ValueKind == JsonValueKind.Object
            && content.TryGetProperty("parts", out var parts) && parts.ValueKind == JsonValueKind.Array)
            foreach (var p in parts.EnumerateArray())
            {
                if (p.TryGetProperty("thought", out var th) && th.ValueKind == JsonValueKind.True) continue;
                if (p.TryGetProperty("text", out var tx) && tx.ValueKind == JsonValueKind.String) text.Append(tx.GetString());
            }
        if (c.TryGetProperty("finishReason", out var f) && f.ValueKind == JsonValueKind.String) finish = f.GetString();
        return null;
    }

    public async Task<LlmModelList> ListModelsAsync(string baseUrl, string apiKey, CancellationToken ct)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(LlmHttp.ListTimeout);
        var models = new List<LlmModel>();
        string? pageToken = null;
        try
        {
            for (var page = 0; page < 10; page++)
            {
                var url = $"{baseUrl}/models?pageSize=1000" + (pageToken is null ? "" : $"&pageToken={Uri.EscapeDataString(pageToken)}");
                using var req = new HttpRequestMessage(HttpMethod.Get, url);
                req.Headers.Add("x-goog-api-key", apiKey);
                using var res = await http.CreateClient(LlmHttp.ClientName).SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token);
                if (!res.IsSuccessStatusCode)
                {
                    log.LogInformation("Model list from gemini answered {Status}", (int)res.StatusCode);
                    return LlmModelList.Fail(LlmHttp.ListError((int)res.StatusCode, LlmHttp.ParseError(await LlmHttp.ReadErrorBodyAsync(res, cts.Token))));
                }
                await using var stream = await res.Content.ReadAsStreamAsync(cts.Token);
                using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: cts.Token);
                var root = doc.RootElement;
                if (!root.TryGetProperty("models", out var list) || list.ValueKind != JsonValueKind.Array)
                    return page == 0 ? LlmModelList.Fail("llm.models_unavailable") : new LlmModelList(Sorted(models));
                foreach (var m in list.EnumerateArray())
                {
                    if (m.ValueKind != JsonValueKind.Object || !m.TryGetProperty("name", out var n) || n.ValueKind != JsonValueKind.String) continue;
                    var methods = m.TryGetProperty("supportedGenerationMethods", out var sm) && sm.ValueKind == JsonValueKind.Array
                        ? sm.EnumerateArray().Select(x => x.GetString()).ToList() : [];
                    if (!methods.Contains("generateContent")) continue;
                    var id = n.GetString()!.StartsWith("models/", StringComparison.Ordinal) ? n.GetString()!["models/".Length..] : n.GetString()!;
                    if (!LlmProviders.IsModelId(id)) continue;
                    models.Add(new LlmModel(id, m.TryGetProperty("displayName", out var d) && d.ValueKind == JsonValueKind.String ? d.GetString() : null));
                }
                pageToken = root.TryGetProperty("nextPageToken", out var next) && next.ValueKind == JsonValueKind.String && next.GetString()!.Length > 0
                    ? next.GetString() : null;
                if (pageToken is null) break;
            }
            return new LlmModelList(Sorted(models));
        }
        catch (Exception e) when (e is HttpRequestException or IOException or JsonException or OperationCanceledException && !ct.IsCancellationRequested)
        {
            log.LogInformation("Model list from gemini failed: {Type}", e.GetType().Name);
            return LlmModelList.Fail("llm.models_unavailable");
        }
    }

    private static List<LlmModel> Sorted(List<LlmModel> models) =>
        models.DistinctBy(m => m.Id).OrderBy(m => m.Id, StringComparer.Ordinal).ToList();
}
