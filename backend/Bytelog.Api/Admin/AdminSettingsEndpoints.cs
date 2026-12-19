using System.Security.Claims;
using Bytelog.Api.Auth;
using Bytelog.Api.Settings;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Admin;

/// <param name="Configured">The OAuth app's credentials are stored; only then can it be enabled.</param>
/// <param name="ClientId">Shown back to the admin. The secret never leaves the server.</param>
public sealed record ProviderSettingDto(string Key, string Name, bool Configured, bool Enabled, string? ClientId);
public sealed record CommentSettingsDto(bool AllowMembers, bool AllowGuests, IReadOnlyList<ProviderSettingDto> Providers);
public sealed record CommentSettingsInput(bool AllowMembers, bool AllowGuests, string[]? Providers);
/// <param name="ClientSecret">Empty keeps the stored secret.</param>
public sealed record OAuthCredentialInput(string? ClientId, string? ClientSecret);

public static class AdminSettingsEndpoints
{
    private const int MaxLength = 1000;

    public static RouteGroupBuilder MapAdminGroup(this IEndpointRouteBuilder app) =>
        app.MapGroup("/api/admin").WithTags("Admin").RequireAuthorization(p => p.RequireRole(CurrentUser.AdminRole));

    public static void MapAdminSettingsEndpoints(this RouteGroupBuilder admin)
    {
        admin.MapGet("/settings/comments", Get);
        admin.MapPut("/settings/comments", Put);
        admin.MapPut("/settings/oauth/{key}", PutCredential);
        admin.MapDelete("/settings/oauth/{key}", DeleteCredential);
    }

    private static async Task<Ok<CommentSettingsDto>> Get(SiteSettingsService settings, OAuthCredentialStore credentials) =>
        TypedResults.Ok(ToDto(await settings.GetCommentsAsync(), credentials));

    private static async Task<Results<Ok<CommentSettingsDto>, ValidationProblem>> Put(
        CommentSettingsInput input, SiteSettingsService settings, OAuthCredentialStore credentials)
    {
        var keys = (input.Providers ?? []).Distinct().ToArray();
        var unknown = keys.Where(k => ExternalProviders.Find(k) is null).ToArray();
        if (unknown.Length > 0)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["providers"] = [$"Unknown: {string.Join(", ", unknown)}"] });
        var value = new CommentSettings(keys, input.AllowGuests, input.AllowMembers);
        await settings.SetCommentsAsync(value);
        return TypedResults.Ok(ToDto(value, credentials));
    }

    private static async Task<Results<Ok<CommentSettingsDto>, NotFound, ValidationProblem>> PutCredential(
        string key, OAuthCredentialInput input, ClaimsPrincipal user, SiteSettingsService settings, OAuthCredentialStore credentials)
    {
        if (ExternalProviders.Find(key) is null) return TypedResults.NotFound();
        var clientId = input.ClientId?.Trim() ?? "";
        var secret = string.IsNullOrWhiteSpace(input.ClientSecret) ? null : input.ClientSecret.Trim();
        var errors = new Dictionary<string, string[]>();
        if (clientId.Length is 0 or > MaxLength || clientId.Any(char.IsWhiteSpace))
            errors["clientId"] = ["Client ID를 확인해 주세요."];
        if (secret is { Length: > MaxLength } || secret?.Any(char.IsWhiteSpace) == true)
            errors["clientSecret"] = ["Client Secret을 확인해 주세요."];
        else if (secret is null && !credentials.IsConfigured(key))
            errors["clientSecret"] = ["Client Secret을 입력해 주세요."];
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);

        await credentials.SetAsync(key, clientId, secret, user.Id());
        return TypedResults.Ok(ToDto(await settings.GetCommentsAsync(), credentials));
    }

    private static async Task<Results<Ok<CommentSettingsDto>, NotFound>> DeleteCredential(
        string key, SiteSettingsService settings, OAuthCredentialStore credentials)
    {
        if (ExternalProviders.Find(key) is null) return TypedResults.NotFound();
        await credentials.RemoveAsync(key);
        return TypedResults.Ok(ToDto(await settings.GetCommentsAsync(), credentials));
    }

    private static CommentSettingsDto ToDto(CommentSettings s, OAuthCredentialStore credentials) => new(
        s.AllowMembers, s.AllowGuests,
        ExternalProviders.All.Select(p => new ProviderSettingDto(
            p.Key, p.Name, credentials.IsConfigured(p.Key), s.Providers.Contains(p.Key), credentials.Get(p.Key)?.ClientId)).ToList());
}
