using System.Text;
using Anthropic;
using Anthropic.Exceptions;
using Anthropic.Models.Beta.Messages;

namespace Bytelog.Api.Translation;

/// <summary>How one translation call ended.</summary>
/// <param name="Error">A short code for the post's author and admins (never the provider's words or the key).</param>
/// <param name="RetryLater">Rate limited or overloaded: keep it pending and try again later.</param>
public sealed record TranslationOutcome(bool Ok, string? Title, string Body, string? Error = null, bool RetryLater = false)
{
    public static TranslationOutcome Fail(string code) => new(false, null, "", code);
    public static readonly TranslationOutcome Later = new(false, null, "", null, RetryLater: true);
}

/// <summary>Translates a post with Claude (Anthropic API), one streamed call per target language.</summary>
public sealed class ClaudeTranslator(ILogger<ClaudeTranslator> log)
{
    public const int MaxTokens = 64000;
    private const string FallbackBeta = "server-side-fallback-2026-07-01";

    /// <summary>Models that re-serve a refused request from a recommended fallback model within the same call.</summary>
    private static readonly string[] FallbackModels = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2"];

    /// <summary>Tests point the client at a local stand-in for the API.</summary>
    internal string? BaseUrl { get; init; }

    public async Task<TranslationOutcome> TranslateAsync(
        string apiKey, string model, string from, string to, string? title, string body, CancellationToken ct)
    {
        using var client = BaseUrl is null ? new AnthropicClient { ApiKey = apiKey } : new AnthropicClient { ApiKey = apiKey, BaseUrl = BaseUrl };
        var messages = new List<BetaMessageParam>
        {
            new BetaUserMessageParam { Content = TranslationRules.UserMessage(from, to, title, body) },
        };
        var output = new BetaOutputConfig
        {
            Effort = Effort.Medium,
            Format = new BetaJsonOutputFormat { Schema = TranslationRules.Schema() },
        };
        // Fields left unset are not sent; a model without server-side fallbacks gets neither the beta nor the field.
        var parameters = FallbackModels.Contains(model)
            ? new MessageCreateParams
            {
                Model = model, MaxTokens = MaxTokens, System = TranslationRules.SystemPrompt, Messages = messages, OutputConfig = output,
                Betas = [FallbackBeta],
                Fallbacks = new Default(),
            }
            : new MessageCreateParams
            {
                Model = model, MaxTokens = MaxTokens, System = TranslationRules.SystemPrompt, Messages = messages, OutputConfig = output,
            };

        var text = new StringBuilder();
        string? stop = null;
        try
        {
            await foreach (var ev in client.Beta.Messages.CreateStreaming(parameters, ct))
            {
                if (ev.TryPickContentBlockStart(out var start))
                {
                    // After a mid-stream fallback the fallback model continues from the text before
                    // the boundary; the reply is what comes after it.
                    if (start.ContentBlock.TryPickBetaFallback(out _)) text.Clear();
                }
                else if (ev.TryPickContentBlockDelta(out var delta) && delta.Delta.TryPickText(out var t))
                {
                    text.Append(t.Text);
                }
                else if (ev.TryPickDelta(out var messageDelta) && messageDelta.Delta.StopReason is { } reason)
                {
                    stop = reason.Raw();
                }
            }
        }
        catch (AnthropicUnauthorizedException) { return TranslationOutcome.Fail("llm.auth"); }
        catch (AnthropicForbiddenException) { return TranslationOutcome.Fail("llm.auth"); }
        catch (AnthropicNotFoundException) { return TranslationOutcome.Fail("llm.model"); }
        catch (AnthropicRateLimitException) { return TranslationOutcome.Later; }
        catch (AnthropicOverloadedException) { return TranslationOutcome.Later; }
        catch (AnthropicSseException e) when (e.Type?.Raw() is "rate_limit_error" or "overloaded_error")
        {
            return TranslationOutcome.Later;
        }
        catch (AnthropicServiceException e)
        {
            log.LogWarning("Translation call failed: {Type}", e.GetType().Name);
            return TranslationOutcome.Fail("llm.error");
        }
        catch (AnthropicIOException e)
        {
            log.LogWarning("Translation call failed: {Type}", e.GetType().Name);
            return TranslationOutcome.Fail("llm.error");
        }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested)
        {
            return TranslationOutcome.Fail("llm.error");   // timed out
        }

        // The stop reason decides whether there is a reply to read at all.
        switch (stop)
        {
            case "refusal": return TranslationOutcome.Fail("translate.refused");
            case "max_tokens": return TranslationOutcome.Fail("translate.too_long");
            case "end_turn": break;
            default:
                log.LogWarning("Translation stopped with {StopReason}", stop ?? "(none)");
                return TranslationOutcome.Fail("llm.error");
        }

        return TranslationRules.TryParse(text.ToString(), title is not null, body.Length > 0, out var tTitle, out var tBody)
            ? new TranslationOutcome(true, tTitle, tBody)
            : TranslationOutcome.Fail("translate.invalid");
    }
}
