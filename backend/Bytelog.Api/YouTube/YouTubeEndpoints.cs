using System.Security.Claims;
using System.Threading.RateLimiting;
using Bytelog.Api.Auth;
using Bytelog.Api.LinkPreviews;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.YouTube;

/// <param name="ApiKey">The new key; "" removes the stored one.</param>
public sealed record YouTubeSettingsInput(string? ApiKey);

/// <param name="ApiKey">A key to try before saving it; null tries the stored one.</param>
public sealed record YouTubeTestInput(string? ApiKey);

public sealed record YouTubeStatusDto(bool Configured);

public static class YouTubeEndpoints
{
    public const string RateLimitPolicy = "youtube-search";
    public const string TestRateLimitPolicy = "youtube-test";

    public static IServiceCollection AddYouTube(this IServiceCollection services, IConfiguration config)
    {
        services.Configure<YouTubeOptions>(config.GetSection(YouTubeOptions.Section));
        services.AddSingleton<YouTubeSettingsStore>();
        services.AddSingleton<IYouTubeThumbs, PosterThumbs>();
        services.AddSingleton<YouTubeSearchService>();
        YouTubeSearchService.Configure(services);
        services.Configure<Microsoft.AspNetCore.RateLimiting.RateLimiterOptions>(o =>
        {
            // Each search costs 101 of the key's 10 000 daily units, the whole site's: an admin not too
            // often, a member a share of the day that leaves the rest of it to everyone else.
            o.AddPolicy(RateLimitPolicy, ctx => RateLimitPartition.GetFixedWindowLimiter(
                ctx.User.Id() is { } id ? $"user:{id}" : Http.ClientAddress.Key(ctx),
                _ => ctx.User.IsAdmin()
                    ? new FixedWindowRateLimiterOptions { PermitLimit = 60, Window = TimeSpan.FromMinutes(10) }
                    : new FixedWindowRateLimiterOptions { PermitLimit = 20, Window = TimeSpan.FromDays(1) }));
            o.AddPolicy(TestRateLimitPolicy, ctx => RateLimitPartition.GetFixedWindowLimiter(
                ctx.User.Id() is { } id ? $"user:{id}" : Http.ClientAddress.Key(ctx),
                _ => new FixedWindowRateLimiterOptions { PermitLimit = 10, Window = TimeSpan.FromMinutes(10) }));
        });
        return services;
    }

    public static void MapYouTubeEndpoints(this IEndpointRouteBuilder app, RouteGroupBuilder admin)
    {
        var g = app.MapGroup("/api/youtube").WithTags("YouTube").RequireAuthorization();
        g.MapGet("/status", Status);
        g.MapGet("/search", Search).RequireRateLimiting(RateLimitPolicy);

        admin.MapGet("/settings/youtube", async (YouTubeSettingsStore store) => TypedResults.Ok(await store.GetAsync()));
        admin.MapPut("/settings/youtube", PutSettings);
        admin.MapDelete("/settings/youtube", async (YouTubeSettingsStore store) =>
        {
            await store.SetKeyAsync(null);
            return TypedResults.Ok(await store.GetAsync());
        });
        admin.MapPost("/settings/youtube/test", Test).RequireRateLimiting(TestRateLimitPolicy);
    }

    /// <summary>Only those who may write posts search (the same rule as link cards and code embeds).</summary>
    private static async Task<ProblemHttpResult?> MayWriteAsync(ClaimsPrincipal user, Settings.SiteSettingsService settings, Mail.EmailVerification verification)
    {
        if (!await verification.MayWriteAsync(user.Id()!.Value, user.IsAdmin()))
            return TypedResults.Problem("email.unverified", statusCode: StatusCodes.Status403Forbidden);
        if ((await settings.GetSiteAsync()).OnlyAdminsCanPost && !user.IsAdmin())
            return TypedResults.Problem("entry.owner_only", statusCode: StatusCodes.Status403Forbidden);
        return null;
    }

    /// <summary>Whether video search can be used (a key is set), for the editor's search tab.</summary>
    private static async Task<Results<Ok<YouTubeStatusDto>, ProblemHttpResult>> Status(
        ClaimsPrincipal user, Settings.SiteSettingsService settings, Mail.EmailVerification verification, YouTubeSettingsStore store)
    {
        if (await MayWriteAsync(user, settings, verification) is { } refused) return refused;
        return TypedResults.Ok(new YouTubeStatusDto((await store.GetAsync()).ApiKeySet));
    }

    /// <summary>
    /// YouTube videos for the editor's video search: 12 a page, with their length, view count and a
    /// thumbnail kept on this site (GET /api/link-previews/{id}/image).
    /// </summary>
    private static async Task<Results<Ok<YouTubeSearchDto>, ValidationProblem, ProblemHttpResult>> Search(
        string? q, string? pageToken, HttpContext ctx, ClaimsPrincipal user, Settings.SiteSettingsService settings,
        Mail.EmailVerification verification, YouTubeSettingsStore store, YouTubeSearchService search, CancellationToken ct)
    {
        if (await MayWriteAsync(user, settings, verification) is { } refused) return refused;
        var query = YouTubeSearchService.NormalizeQuery(q);
        if (query is null || !YouTubeSearchService.IsPageToken(pageToken))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { [query is null ? "q" : "pageToken"] = ["youtube.query"] });
        if (await store.OpenKeyAsync() is not { } key) return Problem("youtube.not_configured");
        try
        {
            return TypedResults.Ok(await search.SearchAsync(key, query, pageToken, Http.Locales.Of(ctx), ct));
        }
        catch (YouTubeException ex)
        {
            return Problem(ex.Code);
        }
    }

    private static async Task<Results<Ok<YouTubeSettingsDto>, ValidationProblem>> PutSettings(YouTubeSettingsInput input, YouTubeSettingsStore store)
    {
        var key = input.ApiKey?.Trim();
        if (key is { Length: 0 })
        {
            await store.SetKeyAsync(null);
            return TypedResults.Ok(await store.GetAsync());
        }
        if (!YouTubeSettingsStore.IsKey(key))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["apiKey"] = ["youtube.api_key"] });
        await store.SetKeyAsync(key);
        return TypedResults.Ok(await store.GetAsync());
    }

    /// <summary>One cheap call with the given (or stored) key: 204 when YouTube accepts it.</summary>
    private static async Task<Results<NoContent, ValidationProblem, ProblemHttpResult>> Test(
        YouTubeTestInput? input, YouTubeSettingsStore store, YouTubeSearchService search, CancellationToken ct)
    {
        var typed = input?.ApiKey?.Trim();
        if (typed is { Length: > 0 } && !YouTubeSettingsStore.IsKey(typed))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["apiKey"] = ["youtube.api_key"] });
        var key = typed is { Length: > 0 } ? typed : await store.OpenKeyAsync();
        if (key is null) return Problem("youtube.not_configured");
        try
        {
            await search.TestAsync(key, ct);
            return TypedResults.NoContent();
        }
        catch (YouTubeException ex)
        {
            return Problem(ex.Code);
        }
    }

    private static ProblemHttpResult Problem(string code) => TypedResults.Problem(code, statusCode: code switch
    {
        "youtube.not_configured" => StatusCodes.Status409Conflict,
        "youtube.quota" => StatusCodes.Status429TooManyRequests,
        "youtube.key_invalid" => StatusCodes.Status502BadGateway,
        _ => StatusCodes.Status502BadGateway, // youtube.fetch
    });
}
