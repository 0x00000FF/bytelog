using System.Net;
using System.Security.Claims;
using Bytelog.Api.Data;
using Bytelog.Api.Settings;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Auth;

public sealed record ProviderDto(string Key, string Name);
/// <param name="Guestbook">The guestbook is open (to the same people as comments).</param>
/// <param name="Captcha">The challenge guests answer, and where (null when none is asked).</param>
public sealed record CommentOptionsDto(bool Members, bool Guests, IReadOnlyList<ProviderDto> Providers, bool Guestbook = true,
    Captcha.PublicCaptchaDto? Captcha = null);

public static class ExternalAuthEndpoints
{
    public static void MapExternalAuthEndpoints(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/auth").WithTags("Auth");
        g.MapGet("/comment-options", Options);
        g.MapGet("/sign-in-options", async (OAuthCredentialStore credentials, SiteSettingsService settings) =>
            TypedResults.Ok((await SignInEnabledAsync(credentials, settings)).Select(p => new ProviderDto(p.Key, ExternalProviders.NameOf(p, credentials))).ToList()));
        g.MapGet("/external/{key}", Challenge);
        g.MapGet("/external/{key}/link", LinkChallenge).RequireAuthorization();
        g.MapGet("/external/{key}/done", Done);
    }

    /// <summary>Providers offered for comments: configured on the server and enabled by an admin.</summary>
    public static async Task<IReadOnlyList<ExternalProviders.Provider>> EnabledAsync(OAuthCredentialStore credentials, SiteSettingsService settings)
    {
        var chosen = (await settings.GetCommentsAsync()).Providers;
        return ExternalProviders.All.Where(p => chosen.Contains(p.Key) && credentials.IsConfigured(p.Key)).ToList();
    }

    /// <summary>Providers offered for signing in to accounts (and for linking to one).</summary>
    public static async Task<IReadOnlyList<ExternalProviders.Provider>> SignInEnabledAsync(OAuthCredentialStore credentials, SiteSettingsService settings)
    {
        var chosen = (await settings.GetCommentsAsync()).SignInProviders;
        return ExternalProviders.All.Where(p => chosen.Contains(p.Key) && credentials.IsConfigured(p.Key)).ToList();
    }

    private static async Task<Ok<CommentOptionsDto>> Options(
        OAuthCredentialStore credentials, SiteSettingsService settings, Captcha.CaptchaStore captcha)
    {
        var s = await settings.GetCommentsAsync();
        var providers = (await EnabledAsync(credentials, settings)).Select(p => new ProviderDto(p.Key, ExternalProviders.NameOf(p, credentials))).ToList();
        return TypedResults.Ok(new CommentOptionsDto(s.AllowMembers, s.AllowGuests, providers, s.Guestbook,
            s.AllowGuests ? await captcha.ActiveAsync() : null));
    }

    private static async Task<Results<ChallengeHttpResult, NotFound>> Challenge(
        string key, string? returnUrl, OAuthCredentialStore credentials, SiteSettingsService settings)
    {
        var p = (await SignInEnabledAsync(credentials, settings)).Concat(await EnabledAsync(credentials, settings)).FirstOrDefault(x => x.Key == key);
        if (p is null) return TypedResults.NotFound();
        var props = new AuthenticationProperties
        {
            RedirectUri = $"/api/auth/external/{key}/done?returnUrl={Uri.EscapeDataString(SafeReturnUrl(returnUrl))}",
        };
        return TypedResults.Challenge(props, [p.Scheme]);
    }

    /// <summary>
    /// Leaves for the provider to link an identity to the signed-in account. The ticket comes from
    /// <c>POST /api/me/identities/{key}/link</c> (after the password) and must name this browser's
    /// session: a ticket passed to someone else's browser starts nothing.
    /// </summary>
    private static async Task<IResult> LinkChallenge(
        string key, string? ticket, ClaimsPrincipal principal, LinkTickets tickets, OAuthCredentialStore credentials, SiteSettingsService settings)
    {
        var link = tickets.Read(ticket);
        var p = (await SignInEnabledAsync(credentials, settings)).FirstOrDefault(x => x.Key == key);
        if (link is null || !link.StartedBy(key, principal.Id(), SessionStore.CurrentId(principal)))
            return Hop(SecurityPage("sso.expired"));
        if (p is null) return Hop(SecurityPage("sso.unavailable"));
        var props = new AuthenticationProperties { RedirectUri = $"/api/auth/external/{key}/done" };
        SsoIntent.SetLink(props, link);
        return TypedResults.Challenge(props, [p.Scheme]);
    }

    /// <summary>
    /// Back from the provider. Linking: attaches the identity to the account that started it. Signing
    /// in: the account the identity is linked to (two-step verification still applies), or, for a
    /// provider allowed for comments, a new commenter account. Never matched by email.
    /// </summary>
    private static async Task<IResult> Done(
        string key, string? returnUrl, HttpContext ctx, UserRepository users, IdentityRepository identities, LoginEvents events,
        OAuthCredentialStore credentials, SiteSettingsService settings, SessionStore sessions, TwoFactorTickets twoFactor,
        PasskeyService passkeys)
    {
        var result = await ctx.AuthenticateAsync(ExternalProviders.SignInScheme);
        await ctx.SignOutAsync(ExternalProviders.SignInScheme);
        var link = SsoIntent.ReadLink(result.Properties);
        var failed = link is not null ? Hop(SecurityPage("sso.failed")) : Results.Redirect("/login?error=external");
        if (!result.Succeeded || ExternalProviders.Find(key) is not { } provider) return failed;

        var principal = result.Principal!;
        var providerKey = principal.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrEmpty(providerKey) || providerKey.Length > 1000) return failed;

        var name = Text.PlainText.Normalize(principal.FindFirstValue(ClaimTypes.Name), singleLine: true);
        var shortName = name.Length == 0 ? null : name[..Math.Min(name.Length, 40)];
        var email = principal.FindFirstValue(ClaimTypes.Email) is { Length: > 0 and <= 320 } e ? e : null;
        var avatar = principal.Claims
            .Where(c => c.Type.Contains("avatar", StringComparison.OrdinalIgnoreCase)
                        || c.Type.Contains("picture", StringComparison.OrdinalIgnoreCase)
                        || c.Type.Contains("image", StringComparison.OrdinalIgnoreCase))
            .Select(c => c.Value)
            .FirstOrDefault(v => v.StartsWith("https://", StringComparison.Ordinal) && v.Length <= 1000);

        var signInAllowed = (await SignInEnabledAsync(credentials, settings)).Contains(provider);
        if (link is not null)
        {
            if (link.Provider != key) return failed;
            // The session that asked must still be live and still be that user's.
            if (await sessions.GetAsync(link.SessionId) is not { Valid: true } state || state.UserId != link.UserId)
                return Hop(SecurityPage("sso.expired"));
            if (!signInAllowed) return Hop(SecurityPage("sso.unavailable"));
            return await identities.LinkAsync(link.UserId, key, providerKey, email, shortName) switch
            {
                IdentityRepository.LinkResult.Linked or IdentityRepository.LinkResult.AlreadyLinked => Hop(SecurityPage(null)),
                IdentityRepository.LinkResult.Taken => Hop(SecurityPage("sso.taken")),
                _ => Hop(SecurityPage("sso.provider_linked")),
            };
        }

        var commentsAllowed = (await EnabledAsync(credentials, settings)).Contains(provider);
        UserRow? user;
        if (await identities.FindAsync(key, providerKey) is { } found)
        {
            user = await users.FindByIdAsync(found.UserId);
            // A provider allowed only for comments signs in only the commenter accounts it created.
            if (user is null || !(signInAllowed || (commentsAllowed && user.Kind == "external" && user.Provider == key)))
                return Results.Redirect("/login?error=not_linked");
            await identities.TouchAsync(found.Id, email, shortName, avatar);
        }
        else
        {
            if (!commentsAllowed) return Results.Redirect("/login?error=not_linked");
            user = await users.CreateExternalAsync(key, providerKey, shortName, email, avatar);
        }

        var meta = Http.RequestMeta.From(ctx);
        if (user.Suspended)
        {
            await events.AddAsync(user.Id, user.Username, "sns", "suspended", meta, provider: key);
            return Results.Redirect("/login?error=suspended");
        }
        var target = SafeReturnUrl(returnUrl);
        if (user.TwoFactor)
        {
            twoFactor.Issue(ctx, user.Id);
            var passkey = await passkeys.CountAsync(user.Id) > 0 ? "&passkey=1" : "";
            return Results.Redirect($"/login?step=2fa{passkey}&next={Uri.EscapeDataString(target)}");
        }
        var sid = await AuthEndpoints.SignInAsync(ctx, user);
        await events.AddAsync(user.Id, user.Username, "sns", "success", meta, sessionId: sid, provider: key);
        return Hop(target);
    }

    /// <summary>The account security page, with the outcome of a link (null: linked).</summary>
    public static string SecurityPage(string? error) => error is null ? "/me/security?sso=linked" : $"/me/security?sso_error={error}";

    /// <summary>
    /// A page that moves on to <paramref name="url"/>. That last hop is a same-site navigation on
    /// purpose: the session cookie is SameSite=Strict and would not ride along a redirect chain that
    /// started at the provider.
    /// </summary>
    public static IResult Hop(string url)
    {
        var target = WebUtility.HtmlEncode(SafeReturnUrl(url));
        return Results.Content(
            $"""<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url={target}"><title>…</title>""",
            "text/html; charset=utf-8");
    }

    /// <summary>
    /// Only same-site paths: "/e/abc" yes, "//evil.example" or "https://evil.example" no. Browsers
    /// drop tabs and line breaks from a URL and read "\" as "/", so "/\t/evil.example" would leave
    /// the site: control characters, spaces and backslashes are refused anywhere in it.
    /// </summary>
    public static string SafeReturnUrl(string? url) =>
        url is { Length: > 0 and <= 500 } u && u.StartsWith('/') && !u.StartsWith("//")
        && !u.Any(c => c == '\\' || c <= ' ' || c == '\u007f') ? u : "/";
}
