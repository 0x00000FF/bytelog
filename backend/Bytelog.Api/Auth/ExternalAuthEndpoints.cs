using System.Net;
using System.Security.Claims;
using Bytelog.Api.Data;
using Bytelog.Api.Settings;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Auth;

public sealed record ProviderDto(string Key, string Name);
public sealed record CommentOptionsDto(bool Members, bool Guests, IReadOnlyList<ProviderDto> Providers);

public static class ExternalAuthEndpoints
{
    public static void MapExternalAuthEndpoints(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/auth").WithTags("Auth");
        g.MapGet("/comment-options", Options);
        g.MapGet("/external/{key}", Challenge);
        g.MapGet("/external/{key}/done", Done);
    }

    /// <summary>Providers that are both configured on the server and enabled by an admin.</summary>
    public static async Task<IReadOnlyList<ExternalProviders.Provider>> EnabledAsync(OAuthCredentialStore credentials, SiteSettingsService settings)
    {
        var chosen = (await settings.GetCommentsAsync()).Providers;
        return ExternalProviders.All.Where(p => chosen.Contains(p.Key) && credentials.IsConfigured(p.Key)).ToList();
    }

    private static async Task<Ok<CommentOptionsDto>> Options(OAuthCredentialStore credentials, SiteSettingsService settings)
    {
        var s = await settings.GetCommentsAsync();
        var providers = (await EnabledAsync(credentials, settings)).Select(p => new ProviderDto(p.Key, p.Name)).ToList();
        return TypedResults.Ok(new CommentOptionsDto(s.AllowMembers, s.AllowGuests, providers));
    }

    private static async Task<Results<ChallengeHttpResult, NotFound>> Challenge(
        string key, string? returnUrl, OAuthCredentialStore credentials, SiteSettingsService settings)
    {
        var p = (await EnabledAsync(credentials, settings)).FirstOrDefault(x => x.Key == key);
        if (p is null) return TypedResults.NotFound();
        var props = new AuthenticationProperties
        {
            RedirectUri = $"/api/auth/external/{key}/done?returnUrl={Uri.EscapeDataString(SafeReturnUrl(returnUrl))}",
        };
        return TypedResults.Challenge(props, [p.Scheme]);
    }

    /// <summary>
    /// Finishes an SNS sign-in: finds or creates the account, signs it in with the site cookie and
    /// returns a page that moves on to returnUrl. That last hop is a same-site navigation on purpose:
    /// the session cookie is SameSite=Strict and would not ride along a redirect chain that started
    /// at the provider.
    /// </summary>
    private static async Task<IResult> Done(string key, string? returnUrl, HttpContext ctx, UserRepository users, LoginEvents events)
    {
        var result = await ctx.AuthenticateAsync(ExternalProviders.SignInScheme);
        await ctx.SignOutAsync(ExternalProviders.SignInScheme);
        if (!result.Succeeded || ExternalProviders.Find(key) is null) return Results.Redirect("/login?error=external");

        var principal = result.Principal!;
        var providerKey = principal.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrEmpty(providerKey)) return Results.Redirect("/login?error=external");

        var name = Text.PlainText.Normalize(principal.FindFirstValue(ClaimTypes.Name), singleLine: true);
        var email = principal.FindFirstValue(ClaimTypes.Email);
        var avatar = principal.Claims
            .Where(c => c.Type.Contains("avatar", StringComparison.OrdinalIgnoreCase)
                        || c.Type.Contains("picture", StringComparison.OrdinalIgnoreCase)
                        || c.Type.Contains("image", StringComparison.OrdinalIgnoreCase))
            .Select(c => c.Value)
            .FirstOrDefault(v => v.StartsWith("https://", StringComparison.Ordinal) && v.Length <= 1000);

        var user = await users.FindOrCreateExternalAsync(key, providerKey,
            name.Length == 0 ? null : name[..Math.Min(name.Length, 40)], email, avatar);
        if (user.Suspended)
        {
            await events.AddAsync(user.Id, user.Username, "sns", "suspended", Http.RequestMeta.From(ctx));
            return Results.Redirect("/login?error=suspended");
        }
        var sid = await AuthEndpoints.SignInAsync(ctx, user);
        await events.AddAsync(user.Id, user.Username, "sns", "success", Http.RequestMeta.From(ctx), sessionId: sid);

        var target = WebUtility.HtmlEncode(SafeReturnUrl(returnUrl));
        return Results.Content(
            $"""<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url={target}"><title>…</title>""",
            "text/html; charset=utf-8");
    }

    /// <summary>Only same-site paths: "/e/abc" yes, "//evil.example" or "https://evil.example" no.</summary>
    public static string SafeReturnUrl(string? url) =>
        url is { Length: > 0 and <= 500 } u && u.StartsWith('/') && !u.StartsWith("//") && !u.StartsWith("/\\") ? u : "/";
}
