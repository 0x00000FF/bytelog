namespace Bytelog.Api.Translation;

/// <summary>Sends a translation or a model list to the chosen provider.</summary>
public sealed class LlmTranslator(ClaudeTranslator claude, OpenAiChatTranslator chat, GeminiTranslator gemini, AgentTranslator agent)
{
    public Task<TranslationOutcome> TranslateAsync(LlmTarget t, string from, string to, string? title, string body, CancellationToken ct) =>
        t.Provider switch
        {
            LlmProviders.Anthropic => claude.TranslateAsync(t.ApiKey!, t.Model, from, to, title, body, ct),
            LlmProviders.Gemini => gemini.TranslateAsync(t, from, to, title, body, ct),
            LlmProviders.Agent => agent.TranslateAsync(t, from, to, title, body, ct),
            _ => chat.TranslateAsync(t, from, to, title, body, ct),
        };

    /// <param name="baseUrl">The provider's API root (null for Anthropic).</param>
    public Task<LlmModelList> ListModelsAsync(string provider, string? baseUrl, string? apiKey, CancellationToken ct) =>
        provider switch
        {
            LlmProviders.Anthropic => claude.ListModelsAsync(apiKey!, ct),
            LlmProviders.Gemini => gemini.ListModelsAsync(baseUrl!, apiKey!, ct),
            LlmProviders.Agent => Task.FromResult(LlmModelList.Fail("llm.models_unavailable")),
            _ => chat.ListModelsAsync(provider, baseUrl!, apiKey, ct),
        };
}
