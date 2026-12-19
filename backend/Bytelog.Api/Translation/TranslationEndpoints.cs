using System.Security.Claims;
using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Bytelog.Api.Entries;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Translation;

/// <param name="ApiKey">null keeps the stored key; "" removes it.</param>
public sealed record LlmSettingsInput(bool? Enabled, string? Model, string? ApiKey);

public static class TranslationEndpoints
{
    public const int MaxApiKeyLength = 500;

    public static void MapTranslationEndpoints(IEndpointRouteBuilder app, RouteGroupBuilder admin)
    {
        admin.MapGet("/settings/llm", async (LlmSettingsStore store) => TypedResults.Ok(LlmSettingsStore.ToDto(await store.GetAsync())));
        admin.MapPut("/settings/llm", PutSettings);
        admin.MapPost("/settings/llm/test", Test).RequireRateLimiting("llm");

        app.MapPost("/api/entries/{id}/translations/retry", Retry).WithTags("Entries").RequireAuthorization();
    }

    private static async Task<Results<Ok<LlmSettingsDto>, ValidationProblem>> PutSettings(
        LlmSettingsInput input, LlmSettingsStore store, TranslationRepository repo, TranslationQueue queue)
    {
        var errors = new Dictionary<string, string[]>();
        var model = string.IsNullOrWhiteSpace(input.Model) ? LlmSettings.DefaultModel : input.Model.Trim();
        if (!LlmSettings.Models.Contains(model)) errors["model"] = ["llm.model"];
        var key = input.ApiKey?.Trim();
        if (key is { Length: > MaxApiKeyLength } || (key is not null && key.Any(c => char.IsWhiteSpace(c) || char.IsControl(c))))
            errors["apiKey"] = ["llm.api_key"];
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);

        var saved = await store.SetAsync(input.Enabled ?? false, model, key);
        // Whatever waited for a key or for being switched on can go now.
        if (saved.Configured)
            foreach (var id in await repo.PendingEntryIdsAsync()) queue.Enqueue(id);
        return TypedResults.Ok(LlmSettingsStore.ToDto(saved));
    }

    /// <summary>Translates one short sentence with the stored key and model, whether or not translation is switched on.</summary>
    private static async Task<IResult> Test(LlmSettingsStore store, ClaudeTranslator translator, HttpContext ctx)
    {
        var s = await store.GetAsync();
        if (store.OpenKey(s) is not { } key)
            return TypedResults.Problem("llm.not_configured", statusCode: StatusCodes.Status409Conflict);
        var outcome = await translator.TranslateAsync(key, s.Model, "ko", "en", "인사", "안녕하세요. 번역이 잘 되는지 확인합니다.",
            ctx.RequestAborted);
        if (outcome.Ok) return TypedResults.NoContent();
        return outcome.RetryLater
            ? TypedResults.Problem("llm.rate_limited", statusCode: StatusCodes.Status429TooManyRequests)
            : TypedResults.Problem(outcome.Error ?? "llm.error", statusCode: StatusCodes.Status502BadGateway);
    }

    /// <summary>Queues a post's failed (or still waiting) translations again. Its author or an admin.</summary>
    private static async Task<Results<NoContent, NotFound, ProblemHttpResult>> Retry(
        string id, EntryRepository entries, TranslationRepository repo, TranslationQueue queue, ClaimsPrincipal user)
    {
        var e = PublicId.IsValid(id) ? await entries.GetAsync(id) : null;
        if (e is null || e.IsDeleted || e.ParentId is not null) return TypedResults.NotFound();
        var access = (await entries.GetChainAccessAsync([e.Id], user.Id())).GetValueOrDefault(e.Id, ChainAccess.Missing);
        if (access.PrivateBlocked && !user.IsAdmin()) return TypedResults.NotFound();
        if (e.AuthorId != user.Id() && !user.IsAdmin())
            return TypedResults.Problem("translate.forbidden", statusCode: StatusCodes.Status403Forbidden);

        if (await repo.RetryAsync(e.Id) > 0) queue.Enqueue(e.Id);
        return TypedResults.NoContent();
    }
}
