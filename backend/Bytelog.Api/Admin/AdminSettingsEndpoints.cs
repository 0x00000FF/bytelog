using Bytelog.Api.Auth;
using Bytelog.Api.Settings;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Admin;

/// <param name="Configured">The server has OAuth credentials for it; only then can it be enabled.</param>
public sealed record ProviderSettingDto(string Key, string Name, bool Configured, bool Enabled);
public sealed record CommentSettingsDto(bool AllowMembers, bool AllowGuests, IReadOnlyList<ProviderSettingDto> Providers);
public sealed record CommentSettingsInput(bool AllowMembers, bool AllowGuests, string[]? Providers);

public static class AdminSettingsEndpoints
{
    public static RouteGroupBuilder MapAdminGroup(this IEndpointRouteBuilder app) =>
        app.MapGroup("/api/admin").WithTags("Admin").RequireAuthorization(p => p.RequireRole(CurrentUser.AdminRole));

    public static void MapAdminSettingsEndpoints(this RouteGroupBuilder admin)
    {
        admin.MapGet("/settings/comments", Get);
        admin.MapPut("/settings/comments", Put);
    }

    private static async Task<Ok<CommentSettingsDto>> Get(SiteSettingsService settings, IConfiguration config) =>
        TypedResults.Ok(ToDto(await settings.GetCommentsAsync(), config));

    private static async Task<Results<Ok<CommentSettingsDto>, ValidationProblem>> Put(
        CommentSettingsInput input, SiteSettingsService settings, IConfiguration config)
    {
        var keys = (input.Providers ?? []).Distinct().ToArray();
        var unknown = keys.Where(k => ExternalProviders.Find(k) is null).ToArray();
        if (unknown.Length > 0)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["providers"] = [$"Unknown: {string.Join(", ", unknown)}"] });
        var value = new CommentSettings(keys, input.AllowGuests, input.AllowMembers);
        await settings.SetCommentsAsync(value);
        return TypedResults.Ok(ToDto(value, config));
    }

    private static CommentSettingsDto ToDto(CommentSettings s, IConfiguration config) => new(
        s.AllowMembers, s.AllowGuests,
        ExternalProviders.All.Select(p => new ProviderSettingDto(p.Key, p.Name, ExternalProviders.IsConfigured(config, p.Key), s.Providers.Contains(p.Key))).ToList());
}
