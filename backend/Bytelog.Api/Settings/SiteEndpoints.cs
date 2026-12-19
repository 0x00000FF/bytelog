using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Net.Http.Headers;

namespace Bytelog.Api.Settings;

public sealed record PublicSiteDto(
    string Name, string Description, string? SiteUrl, bool RegistrationOpen, string PostPolicy, bool RequireEmailVerification,
    string? IconVersion);
public sealed record SiteIconDto(string? IconVersion);
public sealed record SiteInput(
    string? Name, string? Description, string? SiteUrl, bool AllowRegistration, string? PostPolicy, int? VisitRetentionDays,
    bool RequireEmailVerification = false);

/// <summary>The site's name, description, address and policies.</summary>
public static class SiteEndpoints
{
    public const int MaxNameLength = 60;
    public const int MaxDescriptionLength = 300;

    public static void MapSiteEndpoints(this IEndpointRouteBuilder app, RouteGroupBuilder admin)
    {
        app.MapGet("/api/site", Public).WithTags("Site");
        admin.MapGet("/settings/site", (SiteSettingsService s) => s.GetSiteAsync());
        admin.MapPut("/settings/site", Put);
        // Multipart without the built-in antiforgery token: CSRF is handled for all of /api (see RequestGuards).
        admin.MapPut("/settings/site/icon", PutIcon).DisableAntiforgery().RequireRateLimiting("upload");
        admin.MapDelete("/settings/site/icon", DeleteIcon);
        app.MapGet("/api/site/icon/{name}", GetIcon).WithTags("Site");
    }

    private static async Task<Ok<PublicSiteDto>> Public(SiteSettingsService settings, SiteIconStore icons)
    {
        var s = await settings.GetSiteAsync();
        return TypedResults.Ok(new PublicSiteDto(s.Name, s.Description, s.SiteUrl, s.AllowRegistration, s.PostPolicy, s.RequireEmailVerification,
            await icons.GetVersionAsync()));
    }

    /// <summary>Replaces the site icon with a picture (multipart field "file"): PNG, JPEG, WebP or GIF.</summary>
    private static async Task<Results<Ok<SiteIconDto>, ValidationProblem>> PutIcon(HttpRequest request, SiteIconStore icons, CancellationToken ct)
    {
        static ValidationProblem Refuse(string code) => TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["file"] = [code] });
        if (!request.HasFormContentType) return Refuse("file.missing");
        var form = await request.ReadFormAsync(ct);
        var file = form.Files.GetFile("file");
        if (file is null || file.Length == 0) return Refuse("file.missing");
        if (file.Length > SiteIconImages.MaxBytes) return Refuse(SiteIconImages.FileTooLargeCode);

        byte[] bytes;
        await using (var stream = file.OpenReadStream())
        using (var ms = new MemoryStream((int)file.Length))
        {
            await stream.CopyToAsync(ms, ct);
            bytes = ms.ToArray();
        }
        var (set, error) = await Files.ImageWork.RunAsync(() => SiteIconImages.Make(bytes), ct);
        if (set is null) return Refuse(error!);
        return TypedResults.Ok(new SiteIconDto(await icons.SaveAsync(set, ct)));
    }

    private static async Task<Ok<SiteIconDto>> DeleteIcon(SiteIconStore icons, CancellationToken ct)
    {
        await icons.ResetAsync(ct);
        return TypedResults.Ok(new SiteIconDto(null));
    }

    /// <summary>
    /// The icon in use, by name. Addressed with ?v= of the current version it never changes, so it is
    /// cached for good; without (or with an old one) only briefly.
    /// </summary>
    private static async Task<IResult> GetIcon(string name, string? v, HttpContext ctx, SiteIconStore icons)
    {
        var found = await icons.GetFileAsync(name);
        if (found is not { } f) return TypedResults.NotFound();
        var (file, version) = f;

        var headers = ctx.Response.Headers;
        headers[HeaderNames.ContentSecurityPolicy] = "default-src 'none'; sandbox";
        headers[HeaderNames.CacheControl] = version is not null && v == version
            ? "public, max-age=31536000, immutable"
            : "public, max-age=300";
        headers[HeaderNames.ETag] = file.ETag;
        var match = ctx.Request.Headers.IfNoneMatch;
        if (match.Count > 0 && match.Any(m => m is not null && m.Split(',').Any(t => t.Trim() == file.ETag || t.Trim() == "*")))
            return TypedResults.StatusCode(StatusCodes.Status304NotModified);
        return TypedResults.Bytes(file.Data, file.ContentType);
    }

    private static async Task<Results<Ok<SiteConfig>, ValidationProblem>> Put(SiteInput input, SiteSettingsService settings)
    {
        var errors = new Dictionary<string, string[]>();
        var name = Text.PlainText.Normalize(input.Name, singleLine: true);
        if (name.Length == 0 || Text.PlainText.Length(name) > MaxNameLength) errors["name"] = [$"site.name|{MaxNameLength}"];
        var description = Text.PlainText.Normalize(input.Description, singleLine: true);
        if (Text.PlainText.Length(description) > MaxDescriptionLength) errors["description"] = [$"site.description|{MaxDescriptionLength}"];
        string? url = null;
        if (!string.IsNullOrWhiteSpace(input.SiteUrl))
        {
            if (Uri.TryCreate(input.SiteUrl.Trim(), UriKind.Absolute, out var u) && u.Scheme is "http" or "https"
                && string.IsNullOrEmpty(u.UserInfo) && u.Query.Length == 0 && u.Fragment.Length == 0)
                url = u.GetLeftPart(UriPartial.Path).TrimEnd('/');
            else
                errors["siteUrl"] = ["site.url"];
        }
        if (input.PostPolicy is not (SiteConfig.AdminsPost or SiteConfig.MembersPost)) errors["postPolicy"] = ["site.post_policy"];
        if (input.VisitRetentionDays is not (>= 1 and <= 3650)) errors["visitRetentionDays"] = ["site.retention|1|3650"];
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);

        var value = new SiteConfig(name, description, url, input.AllowRegistration, input.PostPolicy!, input.VisitRetentionDays!.Value,
            input.RequireEmailVerification);
        await settings.SetSiteAsync(value);
        return TypedResults.Ok(value);
    }
}
