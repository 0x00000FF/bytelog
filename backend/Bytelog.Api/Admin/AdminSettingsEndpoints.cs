using System.Security.Claims;
using Bytelog.Api.Auth;
using Bytelog.Api.Settings;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Admin;

/// <param name="Configured">The OAuth app's credentials are stored; only then can it be enabled.</param>
/// <param name="ClientId">Shown back to the admin. The secret never leaves the server.</param>
/// <param name="Enabled">Offered for comments.</param>
/// <param name="SignIn">Offered for signing in to accounts (and linking an identity to one).</param>
public sealed record ProviderSettingDto(string Key, string Name, bool Configured, bool Enabled, string? ClientId, bool SignIn);
/// <param name="Oidc">The generic OpenID Connect provider's settings (null until stored).</param>
/// <param name="Guestbook">The guestbook is open.</param>
/// <param name="Apple">Sign in with Apple's team and key ids (null until stored; the key itself never leaves the server).</param>
public sealed record CommentSettingsDto(bool AllowMembers, bool AllowGuests, IReadOnlyList<ProviderSettingDto> Providers, OidcSettingsDto? Oidc,
    bool Guestbook = true, AppleSettingsDto? Apple = null);
public sealed record AppleSettingsDto(string TeamId, string KeyId);
public sealed record OidcSettingsDto(string DisplayName, string Issuer, string Scopes);
/// <param name="SignIn">null keeps the current choice.</param>
/// <param name="Guestbook">null keeps the current choice.</param>
public sealed record CommentSettingsInput(bool AllowMembers, bool AllowGuests, string[]? Providers, string[]? SignIn = null, bool? Guestbook = null);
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
        admin.MapPut("/settings/oidc", PutOidc);
        admin.MapPut("/settings/apple", PutApple);
        admin.MapDelete("/settings/oidc", DeleteOidc);
    }

    private static async Task<Results<Ok<CommentSettingsDto>, ValidationProblem>> PutOidc(
        OidcSettingsInput input, ClaimsPrincipal user, SiteSettingsService settings, OAuthCredentialStore credentials, IHostEnvironment env)
    {
        // A loopback issuer over plain http only in development (a local stand-in provider).
        var (errors, v) = OidcRules.Validate(input, credentials.IsConfigured(ExternalProviders.Oidc), env.IsDevelopment());
        if (v is null) return TypedResults.ValidationProblem(errors);
        await credentials.SetAsync(ExternalProviders.Oidc, v.ClientId, v.ClientSecret, user.Id(), (v.Issuer, v.DisplayName, v.Scopes));
        return TypedResults.Ok(ToDto(await settings.GetCommentsAsync(), credentials));
    }

    /// <summary>Sign in with Apple: Services ID, team and key ids, and the private key (empty keeps the stored one).</summary>
    private static async Task<Results<Ok<CommentSettingsDto>, ValidationProblem>> PutApple(
        AppleCredentialInput input, ClaimsPrincipal user, SiteSettingsService settings, OAuthCredentialStore credentials)
    {
        var (errors, v) = AppleRules.Validate(input, credentials.IsConfigured(ExternalProviders.Apple));
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);
        await credentials.SetAsync(ExternalProviders.Apple, v.ServicesId, v.Key, user.Id(), apple: (v.TeamId, v.KeyId));
        return TypedResults.Ok(ToDto(await settings.GetCommentsAsync(), credentials));
    }

    private static async Task<Ok<CommentSettingsDto>> DeleteOidc(SiteSettingsService settings, OAuthCredentialStore credentials)
    {
        await credentials.RemoveAsync(ExternalProviders.Oidc);
        return TypedResults.Ok(ToDto(await settings.GetCommentsAsync(), credentials));
    }

    private static async Task<Ok<CommentSettingsDto>> Get(SiteSettingsService settings, OAuthCredentialStore credentials) =>
        TypedResults.Ok(ToDto(await settings.GetCommentsAsync(), credentials));

    private static async Task<Results<Ok<CommentSettingsDto>, ValidationProblem>> Put(
        CommentSettingsInput input, SiteSettingsService settings, OAuthCredentialStore credentials)
    {
        var keys = (input.Providers ?? []).Distinct().ToArray();
        var current = await settings.GetCommentsAsync();
        var signIn = input.SignIn?.Distinct().ToArray() ?? current.SignInProviders;
        var errors = new Dictionary<string, string[]>();
        if (keys.Any(k => ExternalProviders.Find(k) is null)) errors["providers"] = ["sns.unknown_provider"];
        if (signIn.Any(k => ExternalProviders.Find(k) is null)) errors["signIn"] = ["sns.unknown_provider"];
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);
        var value = new CommentSettings(keys, input.AllowGuests, input.AllowMembers, signIn, input.Guestbook ?? current.Guestbook);
        await settings.SetCommentsAsync(value);
        return TypedResults.Ok(ToDto(value, credentials));
    }

    private static async Task<Results<Ok<CommentSettingsDto>, NotFound, ValidationProblem>> PutCredential(
        string key, OAuthCredentialInput input, ClaimsPrincipal user, SiteSettingsService settings, OAuthCredentialStore credentials)
    {
        // The OpenID Connect provider and Apple have their own forms (and checks).
        if (ExternalProviders.Find(key) is null || key is ExternalProviders.Oidc or ExternalProviders.Apple) return TypedResults.NotFound();
        var clientId = input.ClientId?.Trim() ?? "";
        var secret = string.IsNullOrWhiteSpace(input.ClientSecret) ? null : input.ClientSecret.Trim();
        var errors = new Dictionary<string, string[]>();
        if (clientId.Length is 0 or > MaxLength || clientId.Any(char.IsWhiteSpace))
            errors["clientId"] = ["sns.client_id"];
        if (secret is { Length: > MaxLength } || secret?.Any(char.IsWhiteSpace) == true)
            errors["clientSecret"] = ["sns.client_secret"];
        else if (secret is null && !credentials.IsConfigured(key))
            errors["clientSecret"] = ["sns.client_secret_required"];
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);

        await credentials.SetAsync(key, clientId, secret, user.Id());
        return TypedResults.Ok(ToDto(await settings.GetCommentsAsync(), credentials));
    }

    private static async Task<Results<Ok<CommentSettingsDto>, NotFound>> DeleteCredential(
        string key, SiteSettingsService settings, OAuthCredentialStore credentials)
    {
        if (ExternalProviders.Find(key) is null || key == ExternalProviders.Oidc) return TypedResults.NotFound();
        await credentials.RemoveAsync(key);
        return TypedResults.Ok(ToDto(await settings.GetCommentsAsync(), credentials));
    }

    private static CommentSettingsDto ToDto(CommentSettings s, OAuthCredentialStore credentials) => new(
        s.AllowMembers, s.AllowGuests,
        ExternalProviders.All.Select(p => new ProviderSettingDto(
            p.Key, ExternalProviders.NameOf(p, credentials), credentials.IsConfigured(p.Key), s.Providers.Contains(p.Key),
            credentials.Get(p.Key)?.ClientId, s.SignInProviders.Contains(p.Key))).ToList(),
        credentials.Get(ExternalProviders.Oidc) is { Authority: { } issuer } c
            ? new OidcSettingsDto(c.DisplayName ?? "", issuer, c.Scopes ?? OidcRules.DefaultScopes)
            : null,
        s.Guestbook,
        credentials.Get(ExternalProviders.Apple) is { TeamId: { } team, KeyId: { } keyId } ? new AppleSettingsDto(team, keyId) : null);
}
