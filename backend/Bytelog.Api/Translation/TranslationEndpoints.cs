using System.Security.Claims;
using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Bytelog.Api.Entries;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Translation;

/// <param name="Provider">null keeps the stored provider.</param>
/// <param name="BaseUrl">openai_compatible only; null keeps the stored one.</param>
/// <param name="Region">glm only ("global" or "china"); null keeps the stored one.</param>
/// <param name="ApiKey">The chosen provider's key: null keeps the stored key; "" removes it. Not for agent.</param>
/// <param name="Agent">agent only: the id of a configured server agent; null keeps the stored one.</param>
public sealed record LlmSettingsInput(bool? Enabled, string? Provider, string? Model, string? BaseUrl, string? Region, string? ApiKey,
    string? Agent = null);

/// <param name="ApiKey">A key to list with before saving it; null uses the stored one.</param>
public sealed record LlmModelsInput(string? Provider, string? BaseUrl, string? Region, string? ApiKey);

public sealed record LlmModelsDto(IReadOnlyList<LlmModel> Models);

public static class TranslationEndpoints
{
    public const int MaxApiKeyLength = 500;

    public static void MapTranslationEndpoints(IEndpointRouteBuilder app, RouteGroupBuilder admin)
    {
        admin.MapGet("/settings/llm", async (LlmSettingsStore store, AgentCatalog agents) =>
            TypedResults.Ok(LlmSettingsStore.ToDto(await store.GetAsync(), agents.Describe())));
        admin.MapPut("/settings/llm", PutSettings);
        admin.MapPost("/settings/llm/models", Models).RequireRateLimiting("llm-models");
        admin.MapPost("/settings/llm/test", Test).RequireRateLimiting("llm");

        app.MapPost("/api/entries/{id}/translations/retry", Retry).WithTags("Entries").RequireAuthorization()
            .RequireRateLimiting("translate-retry");
    }

    /// <summary>Checks the provider and where to reach it, falling back to the stored address and region.</summary>
    private static (string Provider, string? BaseUrl, string? Region) ValidateTarget(
        string? providerInput, string? baseUrlInput, string? regionInput, LlmSettings current, Dictionary<string, string[]> errors)
    {
        var provider = providerInput is null ? current.Provider : providerInput.Trim().ToLowerInvariant();
        if (!LlmProviders.IsProvider(provider)) { errors["provider"] = ["llm.provider"]; return (provider, null, null); }

        string? baseUrl = null;
        if (provider == LlmProviders.OpenAiCompatible)
        {
            baseUrl = LlmProviders.NormalizeBaseUrl(baseUrlInput ?? current.BaseUrl);
            if (baseUrl is null) errors["baseUrl"] = ["llm.base_url"];
        }
        string? region = null;
        if (provider == LlmProviders.Glm)
        {
            region = string.IsNullOrWhiteSpace(regionInput) ? current.Region : regionInput.Trim().ToLowerInvariant();
            if (!LlmProviders.Regions.Contains(region)) errors["region"] = ["llm.region"];
        }
        return (provider, baseUrl, region);
    }

    private static string? ValidateKey(string? input, Dictionary<string, string[]> errors)
    {
        var key = input?.Trim();
        if (key is { Length: > MaxApiKeyLength } || (key is not null && key.Any(c => char.IsWhiteSpace(c) || char.IsControl(c))))
            errors["apiKey"] = ["llm.api_key"];
        return key;
    }

    private static async Task<Results<Ok<LlmSettingsDto>, ValidationProblem>> PutSettings(
        LlmSettingsInput input, LlmSettingsStore store, AgentCatalog agents, TranslationRepository repo, TranslationQueue queue)
    {
        var current = await store.GetAsync();
        var errors = new Dictionary<string, string[]>();
        var (provider, baseUrl, region) = ValidateTarget(input.Provider, input.BaseUrl, input.Region, current, errors);
        var model = input.Model?.Trim() ?? "";
        if (model.Length == 0 && provider == LlmProviders.Anthropic) model = LlmSettings.DefaultModel;
        if (!LlmProviders.IsModelId(model) && !(model.Length == 0 && !LlmProviders.RequiresModel(provider))) errors["model"] = ["llm.model"];
        var key = ValidateKey(input.ApiKey, errors);
        string? agent = null;
        if (provider == LlmProviders.Agent)
        {
            // Only an id from the server's configuration: never a command or a path.
            agent = input.Agent?.Trim() ?? current.Agent;
            if (agents.Find(agent) is null) errors["agent"] = ["llm.agent"];
            if (key is { Length: > 0 }) errors["apiKey"] = ["llm.api_key"];
            key = null;
        }
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);

        var saved = await store.SetAsync(input.Enabled ?? false, provider, model, baseUrl, region, key, agent);
        var dto = LlmSettingsStore.ToDto(saved, agents.Describe());
        // Whatever waited for a key or for being switched on can go now.
        if (dto.Configured)
            foreach (var id in await repo.PendingEntryIdsAsync()) queue.Enqueue(id);
        return TypedResults.Ok(dto);
    }

    /// <summary>The models a provider offers, with a key given here (not saved) or the stored one.</summary>
    private static async Task<IResult> Models(LlmModelsInput input, LlmSettingsStore store, LlmTranslator translator, HttpContext ctx)
    {
        var current = await store.GetAsync();
        var errors = new Dictionary<string, string[]>();
        if (input.Provider is null) errors["provider"] = ["llm.provider"];
        var (provider, baseUrl, region) = ValidateTarget(input.Provider ?? "", input.BaseUrl, input.Region, current, errors);
        var key = ValidateKey(input.ApiKey, errors);
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);
        if (provider == LlmProviders.Agent)
            return TypedResults.Problem("llm.models_unavailable", statusCode: StatusCodes.Status502BadGateway);

        // A stored self-hosted key is only ever sent to the address it was saved for.
        if (string.IsNullOrEmpty(key) && (provider != LlmProviders.OpenAiCompatible || baseUrl == current.BaseUrl))
            key = store.OpenKey(current, provider);
        if (string.IsNullOrEmpty(key) && LlmProviders.RequiresKey(provider))
            return TypedResults.Problem("llm.not_configured", statusCode: StatusCodes.Status409Conflict);

        var list = await translator.ListModelsAsync(provider, LlmProviders.BaseUrlFor(provider, region ?? current.Region, baseUrl),
            string.IsNullOrEmpty(key) ? null : key, ctx.RequestAborted);
        return list.Error switch
        {
            null => TypedResults.Ok(new LlmModelsDto(list.Models)),
            "llm.rate_limited" => TypedResults.Problem(list.Error, statusCode: StatusCodes.Status429TooManyRequests),
            _ => TypedResults.Problem(list.Error, statusCode: StatusCodes.Status502BadGateway),
        };
    }

    /// <summary>Translates one short sentence with the saved provider, model and key, whether or not translation is switched on.</summary>
    private static async Task<IResult> Test(LlmSettingsStore store, LlmTranslator translator, HttpContext ctx)
    {
        if (store.Target(await store.GetAsync()) is not { } target)
            return TypedResults.Problem("llm.not_configured", statusCode: StatusCodes.Status409Conflict);
        var outcome = await translator.TranslateAsync(target, "ko", "en", "인사", "안녕하세요. 번역이 잘 되는지 확인합니다.",
            ctx.RequestAborted);
        if (outcome.Ok) return TypedResults.NoContent();
        if (outcome.Error == "llm.agent_unavailable")
            return TypedResults.Problem(outcome.Error, statusCode: StatusCodes.Status409Conflict);
        return outcome.RetryLater
            ? TypedResults.Problem("llm.rate_limited", statusCode: StatusCodes.Status429TooManyRequests)
            : TypedResults.Problem(outcome.Error ?? "llm.error", statusCode: StatusCodes.Status502BadGateway);
    }

    /// <summary>Queues a post's failed (or still waiting) translations again. Its author or an admin.</summary>
    private static async Task<Results<NoContent, NotFound, ProblemHttpResult>> Retry(
        string id, EntryRepository entries, TranslationRepository repo, TranslationQueue queue, ClaimsPrincipal user)
    {
        var e = PublicId.IsValid(id) ? await entries.GetAsync(id) : null;
        if (e is null || e.IsDeleted || e.ParentId is not null || e.IsGuestbook) return TypedResults.NotFound();
        var access = (await entries.GetChainAccessAsync([e.Id], user.Id())).GetValueOrDefault(e.Id, ChainAccess.Missing);
        if (access.PrivateBlocked && !user.IsAdmin()) return TypedResults.NotFound();
        if (e.AuthorId != user.Id() && !user.IsAdmin())
            return TypedResults.Problem("translate.forbidden", statusCode: StatusCodes.Status403Forbidden);

        if (await repo.RetryAsync(e.Id) > 0) queue.Enqueue(e.Id);
        return TypedResults.NoContent();
    }
}
