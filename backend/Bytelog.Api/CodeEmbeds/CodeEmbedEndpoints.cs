using System.Security.Claims;
using System.Threading.RateLimiting;
using Bytelog.Api.Auth;
using Bytelog.Api.LinkPreviews;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.CodeEmbeds;

public static class CodeEmbedEndpoints
{
    public const string RateLimitPolicy = "code-embed";

    public static IServiceCollection AddCodeEmbeds(this IServiceCollection services, IConfiguration config)
    {
        services.Configure<CodeEmbedOptions>(config.GetSection(CodeEmbedOptions.Section));
        services.AddSingleton<CodeEmbedRepository>();
        services.AddSingleton<CodeEmbedService>();
        // Each call may ask a git host's API a few times, and GitHub allows anonymous callers 60 an hour,
        // the whole server's: a member gets a part of that hour, not several times all of it.
        services.Configure<Microsoft.AspNetCore.RateLimiting.RateLimiterOptions>(o => o.AddPolicy(RateLimitPolicy, ctx =>
            RateLimitPartition.GetFixedWindowLimiter(
                ctx.User.Id() is { } id ? $"user:{id}" : Http.ClientAddress.Key(ctx),
                _ => ctx.User.IsAdmin()
                    ? new FixedWindowRateLimiterOptions { PermitLimit = 30, Window = TimeSpan.FromMinutes(10) }
                    : new FixedWindowRateLimiterOptions { PermitLimit = 20, Window = TimeSpan.FromHours(1) })));
        return services;
    }

    public static void MapCodeEmbedEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/api/code-embeds", Create).WithTags("CodeEmbeds").RequireAuthorization().RequireRateLimiting(RateLimitPolicy);
    }

    public sealed record CodeEmbedRequest(string? Url);

    /// <summary>
    /// A source file from GitHub, GitLab, Gitea/Forgejo (pinned to the commit its ref names now) or
    /// any https URL, for a code embed: the whole file, its language and the line range of the
    /// URL's fragment. Only for those who may write posts.
    /// </summary>
    private static async Task<Results<Ok<CodeEmbedDto>, ValidationProblem, ProblemHttpResult>> Create(
        CodeEmbedRequest? req, ClaimsPrincipal user, Settings.SiteSettingsService settings,
        Mail.EmailVerification verification, LinkFetcher fetcher, CodeEmbedService embeds, CancellationToken ct)
    {
        if (!await verification.MayWriteAsync(user.Id()!.Value, user.IsAdmin()))
            return TypedResults.Problem("email.unverified", statusCode: StatusCodes.Status403Forbidden);
        if ((await settings.GetSiteAsync()).OnlyAdminsCanPost && !user.IsAdmin())
            return TypedResults.Problem("entry.owner_only", statusCode: StatusCodes.Status403Forbidden);

        if (!CodeUrl.TryParse(req?.Url, fetcher.AllowPrivate, out var location, out var error))
            return error == "code.url"
                ? TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["url"] = [error] })
                : Problem(error);
        try
        {
            return TypedResults.Ok(await embeds.GetAsync(location, ct));
        }
        catch (LinkPreviewException ex)
        {
            return Problem(ex.Code);
        }
    }

    private static ProblemHttpResult Problem(string code) => TypedResults.Problem(code, statusCode: code switch
    {
        "code.rate_limited" => StatusCodes.Status429TooManyRequests,
        "code.fetch" => StatusCodes.Status502BadGateway,
        "link.timeout" => StatusCodes.Status504GatewayTimeout,
        _ => StatusCodes.Status422UnprocessableEntity, // not_found, too_large, binary, unsupported, link.blocked
    });
}
