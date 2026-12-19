using System.Security.Claims;
using System.Threading.RateLimiting;
using Bytelog.Api.Auth;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Net.Http.Headers;

namespace Bytelog.Api.LinkPreviews;

public static class LinkPreviewEndpoints
{
    public const string RateLimitPolicy = "link-preview";
    public const string VideoRateLimitPolicy = "video-poster";

    private static RateLimitPartition<string> PerWriter(HttpContext ctx, int permits) => RateLimitPartition.GetFixedWindowLimiter(
        ctx.User.Id() is { } id ? $"user:{id}" : Http.ClientAddress.Key(ctx),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = permits, Window = TimeSpan.FromMinutes(10) });

    public static IServiceCollection AddLinkPreviews(this IServiceCollection services, IConfiguration config)
    {
        services.Configure<LinkPreviewOptions>(config.GetSection(LinkPreviewOptions.Section));
        services.AddSingleton<LinkFetcher>();
        services.AddSingleton<LinkPreviewRepository>();
        services.AddSingleton<LinkPreviewService>();
        services.AddSingleton<VideoPosterService>();
        // Each call may make the server read two documents from the web: per writer, not too often.
        services.Configure<Microsoft.AspNetCore.RateLimiting.RateLimiterOptions>(o =>
        {
            o.AddPolicy(RateLimitPolicy, ctx => PerWriter(ctx, 30));
            // Video posters: one small image per video, usually from the cache.
            o.AddPolicy(VideoRateLimitPolicy, ctx => PerWriter(ctx, 60));
        });
        return services;
    }

    public static void MapLinkPreviewEndpoints(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/link-previews").WithTags("LinkPreviews");
        g.MapPost("/", Create).RequireAuthorization().RequireRateLimiting(RateLimitPolicy);
        g.MapGet("/{id:guid}/image", Image);
        g.MapPost("/video", VideoPoster).RequireAuthorization().RequireRateLimiting(VideoRateLimitPolicy);
    }

    public sealed record LinkPreviewRequest(string? Url);

    /// <summary>
    /// The preview of a link for a link card: title, description, site name and a thumbnail, read
    /// by the server (readers never contact the linked site). Cached per URL for 7 days;
    /// refresh=true reads the page again. Only for those who may write posts.
    /// </summary>
    private static async Task<Results<Ok<LinkPreviewDto>, ValidationProblem, ProblemHttpResult>> Create(
        LinkPreviewRequest? req, bool? refresh, ClaimsPrincipal user, Settings.SiteSettingsService settings,
        Mail.EmailVerification verification, LinkFetcher fetcher, LinkPreviewService previews, CancellationToken ct)
    {
        if (!await verification.MayWriteAsync(user.Id()!.Value, user.IsAdmin()))
            return TypedResults.Problem("email.unverified", statusCode: StatusCodes.Status403Forbidden);
        if ((await settings.GetSiteAsync()).OnlyAdminsCanPost && !user.IsAdmin())
            return TypedResults.Problem("entry.owner_only", statusCode: StatusCodes.Status403Forbidden);

        if (!LinkUrl.TryNormalize(req?.Url, fetcher.AllowPrivate, out var url, out var error))
            return error == "link.blocked"
                ? Problem(error)
                : TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["url"] = [error] });
        try
        {
            return TypedResults.Ok(await previews.GetAsync(url, refresh == true, ct));
        }
        catch (LinkPreviewException ex)
        {
            return Problem(ex.Code);
        }
    }

    public sealed record VideoPosterRequest(string? Provider, string? Id);

    /// <summary>
    /// The poster thumbnail of a YouTube or Vimeo video, read by the server and served like link-card
    /// thumbnails (GET /api/link-previews/{id}/image). Cached per video for 3 days; refresh=true reads again.
    /// </summary>
    private static async Task<Results<Ok<LinkImageDto>, ValidationProblem, ProblemHttpResult>> VideoPoster(
        VideoPosterRequest? req, bool? refresh, ClaimsPrincipal user, Settings.SiteSettingsService settings,
        Mail.EmailVerification verification, VideoPosterService posters, CancellationToken ct)
    {
        if (!await verification.MayWriteAsync(user.Id()!.Value, user.IsAdmin()))
            return TypedResults.Problem("email.unverified", statusCode: StatusCodes.Status403Forbidden);
        if ((await settings.GetSiteAsync()).OnlyAdminsCanPost && !user.IsAdmin())
            return TypedResults.Problem("entry.owner_only", statusCode: StatusCodes.Status403Forbidden);
        if (!VideoPosterService.IsValid(req?.Provider, req?.Id))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["id"] = ["video.invalid"] });
        try
        {
            return TypedResults.Ok(await posters.GetAsync(req!.Provider!, req.Id!, refresh == true, ct));
        }
        catch (LinkPreviewException ex)
        {
            return Problem(ex.Code);
        }
    }

    private static ProblemHttpResult Problem(string code) => TypedResults.Problem(code, statusCode: code switch
    {
        "link.fetch_failed" => StatusCodes.Status502BadGateway,
        "link.timeout" => StatusCodes.Status504GatewayTimeout,
        _ => StatusCodes.Status422UnprocessableEntity, // blocked, not_html, too_large, too_many_redirects, video.not_found
    });

    /// <summary>A link card's thumbnail. Public: it's referenced from documents by id and never changes.</summary>
    private static async Task<Results<FileContentHttpResult, NotFound>> Image(Guid id, HttpContext ctx, LinkPreviewRepository repo)
    {
        var image = await repo.GetImageAsync(id);
        if (image is null) return TypedResults.NotFound();

        var headers = ctx.Response.Headers;
        headers[HeaderNames.ContentSecurityPolicy] = "default-src 'none'; sandbox";
        headers[HeaderNames.CacheControl] = "public, max-age=31536000, immutable";
        headers.XContentTypeOptions = "nosniff";
        return TypedResults.File(image.Data, image.ContentType,
            entityTag: new EntityTagHeaderValue("\"" + Convert.ToHexStringLower(image.Sha256) + "\""));
    }
}
