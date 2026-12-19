using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Settings;

public sealed record PublicSiteDto(
    string Name, string Description, string? SiteUrl, bool RegistrationOpen, string PostPolicy, bool RequireEmailVerification);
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
    }

    private static async Task<Ok<PublicSiteDto>> Public(SiteSettingsService settings)
    {
        var s = await settings.GetSiteAsync();
        return TypedResults.Ok(new PublicSiteDto(s.Name, s.Description, s.SiteUrl, s.AllowRegistration, s.PostPolicy, s.RequireEmailVerification));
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
