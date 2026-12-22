using System.Security.Claims;
using System.Text.Json;
using AspNet.Security.OAuth.Apple;
using AspNet.Security.OAuth.Discord;
using AspNet.Security.OAuth.GitHub;
using AspNet.Security.OAuth.KakaoTalk;
using AspNet.Security.OAuth.Line;
using AspNet.Security.OAuth.LinkedIn;
using AspNet.Security.OAuth.Naver;
using AspNet.Security.OAuth.Reddit;
using AspNet.Security.OAuth.Twitch;
using AspNet.Security.OAuth.Twitter;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Facebook;
using Microsoft.AspNetCore.Authentication.Google;
using Microsoft.AspNetCore.Authentication.MicrosoftAccount;
using Microsoft.AspNetCore.Authentication.OAuth;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.Auth;

/// <summary>
/// SNS and OpenID Connect sign-in. An admin enters each OAuth app's credentials and chooses which
/// configured providers to offer for comments and for signing in to accounts. Each provider's
/// redirect URI is https://{site}/api/auth/signin-{key}.
/// </summary>
public static partial class ExternalProviders
{
    public const string SignInScheme = "External";

    public sealed record Provider(string Key, string Scheme, string Name);

    public static readonly Provider[] All =
    [
        new("naver", "Naver", "네이버"),
        new("kakao", "KakaoTalk", "카카오"),
        new("linkedin", "LinkedIn", "LinkedIn"),
        new("x", "Twitter", "X"),
        new("google", "Google", "Google"),
        new("github", "GitHub", "GitHub"),
        new("facebook", "Facebook", "Facebook"),
        new(Apple, "Apple", "Apple"),
        new("microsoft", "Microsoft", "Microsoft"),
        new("line", "Line", "LINE"),
        new("discord", "Discord", "Discord"),
        new("reddit", "Reddit", "Reddit"),
        new("twitch", "Twitch", "Twitch"),
        new("slack", "Slack", "Slack"),
        new("yahoojp", "YahooJapan", "Yahoo! JAPAN"),
        new(Oidc, "Oidc", "OpenID Connect"),
    ];

    /// <summary>The generic OpenID Connect provider: its issuer and name are set by an admin.</summary>
    public const string Oidc = "oidc";

    /// <summary>Sign in with Apple: its credentials are a team, a key id and a private key, not a client secret.</summary>
    public const string Apple = "apple";

    /// <summary>
    /// Where Apple answers: a cross-site form POST (it does so whenever a name or email is asked for).
    /// Sign-in handlers answer their callbacks in UseAuthentication, before the CSRF header guard, so
    /// this POST never meets it; the correlation cookie and the state it carries protect it, as with
    /// every provider.
    /// </summary>
    public const string AppleCallbackPath = "/api/auth/signin-apple";

    public static Provider? Find(string key) => All.FirstOrDefault(p => p.Key == key);

    /// <summary>The brand name, or the name an admin gave the OpenID Connect provider.</summary>
    public static string NameOf(Provider p, OAuthCredentialStore credentials) =>
        p.Key == Oidc && credentials.Get(Oidc)?.DisplayName is { Length: > 0 } n ? n : p.Name;

    /// <summary>Where a failed or cancelled provider round trip lands: the security page when linking, else the login page.</summary>
    private static async Task RemoteFailure(RemoteFailureContext ctx)
    {
        ctx.HandleResponse();
        if (SsoIntent.ReadLink(ctx.Properties) is not null)
            await ExternalAuthEndpoints.Hop(ExternalAuthEndpoints.SecurityPage("sso.failed")).ExecuteAsync(ctx.HttpContext);
        else
            ctx.Response.Redirect("/login?error=external");
    }

    /// <summary>Stands in until an admin enters the app's credentials; such a provider is never offered.</summary>
    private const string Unconfigured = "unconfigured";

    /// <summary>
    /// Registers every provider up front. Client id and secret come from <see cref="OAuthCredentialStore"/>
    /// whenever the handler options are built, so they can be changed from the admin page.
    /// </summary>
    public static AuthenticationBuilder AddExternalProviders(this AuthenticationBuilder auth)
    {
        Add<NaverAuthenticationOptions>(auth, "naver", (b, s, c) => b.AddNaver(s, c));
        Add<KakaoTalkAuthenticationOptions>(auth, "kakao", (b, s, c) => b.AddKakaoTalk(s, c));
        Add<LinkedInAuthenticationOptions>(auth, "linkedin", (b, s, c) => b.AddLinkedIn(s, c));
        Add<TwitterAuthenticationOptions>(auth, "x", (b, s, c) => b.AddTwitter(s, c));
        Add<GoogleOptions>(auth, "google", (b, s, c) => b.AddGoogle(s, c));
        Add<GitHubAuthenticationOptions>(auth, "github", (b, s, c) => b.AddGitHub(s, c), o => o.Scope.Add("user:email"));
        Add<FacebookOptions>(auth, "facebook", (b, s, c) => b.AddFacebook(s, c));
        // Personal and work or school accounts (the "common" endpoint); the user's id, never their address, is the key.
        Add<MicrosoftAccountOptions>(auth, "microsoft", (b, s, c) => b.AddMicrosoftAccount(s, c));
        Add<LineAuthenticationOptions>(auth, "line", (b, s, c) => b.AddLine(s, c), o =>
        {
            o.Scope.Add("email");
            o.Events.OnCreatingTicket = ctx => { AddFromUser(ctx, "displayName", ClaimTypes.Name); AddFromUser(ctx, "pictureUrl", "urn:line:picture"); return Task.CompletedTask; };
        });
        Add<DiscordAuthenticationOptions>(auth, "discord", (b, s, c) => b.AddDiscord(s, c), o =>
        {
            o.Scope.Add("email");
            o.Events.OnCreatingTicket = ctx =>
            {
                // The name people see is global_name when set; the avatar is on Discord's CDN by user id and hash.
                AddFromUser(ctx, "global_name", ClaimTypes.Name);
                if (ctx.User.TryGetProperty("id", out var id) && ctx.User.TryGetProperty("avatar", out var hash) && hash.ValueKind == JsonValueKind.String
                    && id.GetString() is { } uid && hash.GetString() is { } h && DiscordId().IsMatch(uid) && DiscordHash().IsMatch(h))
                    ctx.Identity?.AddClaim(new("urn:discord:avatar", $"https://cdn.discordapp.com/avatars/{uid}/{h}.png"));
                return Task.CompletedTask;
            };
        });
        Add<RedditAuthenticationOptions>(auth, "reddit", (b, s, c) => b.AddReddit(s, c), o =>
        {
            // Reddit refuses API calls without a User-Agent of the app's own.
            o.UserAgent = "web:bytelog:1.0 (sign-in)";
            o.Events.OnCreatingTicket = ctx =>
            {
                // Its picture URL comes HTML-escaped ("&amp;") in the JSON.
                if (ctx.User.TryGetProperty("icon_img", out var icon) && icon.ValueKind == JsonValueKind.String
                    && System.Net.WebUtility.HtmlDecode(icon.GetString()) is { Length: > 0 and <= 1000 } url && url.StartsWith("https://", StringComparison.Ordinal))
                    ctx.Identity?.AddClaim(new("urn:reddit:avatar", url));
                return Task.CompletedTask;
            };
        });
        Add<TwitchAuthenticationOptions>(auth, "twitch", (b, s, c) => b.AddTwitch(s, c), o =>
        {
            o.Scope.Add("user:read:email");
            // Its channel's offline banner is an "image" too: only the profile picture may become the avatar.
            o.Events.OnCreatingTicket = ctx =>
            {
                foreach (var banner in ctx.Identity?.FindAll("urn:twitch:offlineimageurl").ToList() ?? []) ctx.Identity!.RemoveClaim(banner);
                return Task.CompletedTask;
            };
        });
        // Sign in with Slack: OpenID Connect. A Slack user id is a workspace's, so the key is workspace and user.
        AddKnownOidc(auth, "slack", "https://slack.com", id =>
            id.FindFirst("https://slack.com/team_id")?.Value is { Length: > 0 } team && id.FindFirst("https://slack.com/user_id")?.Value is { Length: > 0 } user
                ? $"{team}:{user}" : null);
        // Yahoo! JAPAN ID (YConnect v2): OpenID Connect; its subject is per app (a pairwise id).
        AddKnownOidc(auth, "yahoojp", "https://auth.login.yahoo.co.jp/yconnect/v2", id => id.FindFirst("sub")?.Value);
        AddApple(auth);
        AddOpenIdConnect(auth);
        return auth;
    }

    /// <summary>Adds a claim from the provider's user JSON (a string field), unless the identity already has that claim.</summary>
    private static void AddFromUser(OAuthCreatingTicketContext ctx, string field, string claim)
    {
        if (ctx.Identity is null || ctx.User.ValueKind != JsonValueKind.Object) return;
        if (ctx.User.TryGetProperty(field, out var v) && v.ValueKind == JsonValueKind.String && v.GetString() is { Length: > 0 } s)
        {
            if (claim == ClaimTypes.Name && ctx.Identity.FindFirst(ClaimTypes.Name) is { } old) ctx.Identity.RemoveClaim(old);
            if (ctx.Identity.FindFirst(claim) is null) ctx.Identity.AddClaim(new(claim, s));
        }
    }

    [System.Text.RegularExpressions.GeneratedRegex("^[0-9]{5,25}$")]
    private static partial System.Text.RegularExpressions.Regex DiscordId();
    [System.Text.RegularExpressions.GeneratedRegex("^(a_)?[0-9a-f]{32}$")]
    private static partial System.Text.RegularExpressions.Regex DiscordHash();

    /// <summary>
    /// Sign in with Apple. The client secret is a token the handler signs with the admin's private key
    /// (renewed before it expires). Asking for the name and email makes Apple answer with a cross-site
    /// form POST, so the correlation cookie is SameSite=None (and Secure); see <see cref="AppleCallbackPath"/>.
    /// Apple sends the name only the first time.
    /// </summary>
    private static void AddApple(AuthenticationBuilder auth)
    {
        var p = Find(Apple)!;
        auth.AddApple(p.Scheme, o =>
        {
            o.CallbackPath = AppleCallbackPath;
            o.SignInScheme = SignInScheme;
            o.CorrelationCookie.SameSite = SameSiteMode.None;
            o.CorrelationCookie.SecurePolicy = CookieSecurePolicy.Always;
            o.Events.OnRemoteFailure = RemoteFailure;
            o.Scope.Add("name");
            o.Scope.Add("email");
            o.GenerateClientSecret = true;
            o.Events.OnCreatingTicket = ctx =>
            {
                if (ctx.Identity is { } id && id.FindFirst(ClaimTypes.Name) is null)
                {
                    var name = string.Join(' ', new[] { id.FindFirst(ClaimTypes.GivenName)?.Value, id.FindFirst(ClaimTypes.Surname)?.Value }
                        .Where(x => !string.IsNullOrWhiteSpace(x)));
                    if (name.Length > 0) id.AddClaim(new(ClaimTypes.Name, name));
                }
                return Task.CompletedTask;
            };
        });
        auth.Services.AddOptions<AppleAuthenticationOptions>(p.Scheme).Configure<OAuthCredentialStore>((o, store) =>
        {
            var c = store.Get(Apple);
            o.ClientId = c?.ClientId ?? Unconfigured;
            o.TeamId = c?.TeamId ?? Unconfigured;
            o.KeyId = c?.KeyId ?? Unconfigured;
            var key = c?.ClientSecret ?? "";
            o.PrivateKey = (_, _) => Task.FromResult(key.AsMemory());
        });
        auth.Services.AddSingleton(new ProviderOptionsReset(p.Key,
            sp => sp.GetRequiredService<IOptionsMonitorCache<AppleAuthenticationOptions>>().TryRemove(p.Scheme)));
    }

    /// <summary>
    /// The generic OpenID Connect provider: authorization code flow with PKCE, the answer in the query
    /// (a cross-site form POST would carry neither the Lax correlation cookie nor the CSRF header).
    /// Issuer, client and scopes come from <see cref="OAuthCredentialStore"/>; the discovery document is
    /// fetched again whenever they change.
    /// </summary>
    /// <summary>
    /// A provider that speaks OpenID Connect at a fixed issuer (Slack, Yahoo! JAPAN): authorization code
    /// with PKCE, the answer in the query, its discovery document and signing keys fetched from the
    /// issuer. Client id and secret come from <see cref="OAuthCredentialStore"/>. <paramref name="subjectKey"/>
    /// picks the user's stable id from the validated claims (the provider key keeps providers apart).
    /// </summary>
    private static void AddKnownOidc(AuthenticationBuilder auth, string key, string authority, Func<ClaimsIdentity, string?> subjectKey)
    {
        var p = Find(key)!;
        auth.AddOpenIdConnect(p.Scheme, o =>
        {
            o.CallbackPath = $"/api/auth/signin-{p.Key}";
            o.SignedOutCallbackPath = $"/api/auth/signout-callback-{p.Key}";
            o.RemoteSignOutPath = $"/api/auth/signout-{p.Key}";
            o.Authority = authority;
            o.SignInScheme = SignInScheme;
            o.ResponseType = "code";
            o.ResponseMode = "query";
            o.UsePkce = true;
            o.SaveTokens = false;
            o.GetClaimsFromUserInfoEndpoint = true;
            o.MapInboundClaims = false;
            o.DisableTelemetry = true;
            o.Scope.Clear();
            foreach (var scope in new[] { "openid", "profile", "email" }) o.Scope.Add(scope);
            o.CorrelationCookie.SameSite = SameSiteMode.Lax;
            o.CorrelationCookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
            o.NonceCookie.SameSite = SameSiteMode.Lax;
            o.NonceCookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
            o.Events.OnRemoteFailure = RemoteFailure;
            o.Events.OnTicketReceived = ctx =>
            {
                if (ctx.Principal?.Identity is ClaimsIdentity id)
                {
                    if (subjectKey(id) is { Length: > 0 and <= 500 } subject) id.AddClaim(new(ClaimTypes.NameIdentifier, subject));
                    var name = id.FindFirst("name")?.Value ?? id.FindFirst("nickname")?.Value ?? id.FindFirst("preferred_username")?.Value;
                    if (name is not null) id.AddClaim(new(ClaimTypes.Name, name));
                    if (id.FindFirst("email")?.Value is { } email) id.AddClaim(new(ClaimTypes.Email, email));
                }
                return Task.CompletedTask;
            };
        });
        auth.Services.AddOptions<OpenIdConnectOptions>(p.Scheme).Configure<OAuthCredentialStore>((o, store) =>
        {
            var c = store.Get(p.Key);
            o.ClientId = c?.ClientId ?? Unconfigured;
            o.ClientSecret = c?.ClientSecret ?? Unconfigured;
        });
        auth.Services.AddSingleton(new ProviderOptionsReset(p.Key,
            sp => sp.GetRequiredService<IOptionsMonitorCache<OpenIdConnectOptions>>().TryRemove(p.Scheme)));
    }

    private static void AddOpenIdConnect(AuthenticationBuilder auth)
    {
        var p = Find(Oidc)!;
        auth.AddOpenIdConnect(p.Scheme, o =>
        {
            o.CallbackPath = "/api/auth/signin-oidc";
            o.SignedOutCallbackPath = "/api/auth/signout-callback-oidc";
            o.RemoteSignOutPath = "/api/auth/signout-oidc";
            o.SignInScheme = SignInScheme;
            o.ResponseType = "code";
            o.ResponseMode = "query";
            o.UsePkce = true;
            o.SaveTokens = false;
            o.GetClaimsFromUserInfoEndpoint = true;
            o.MapInboundClaims = false;
            o.DisableTelemetry = true;
            o.CorrelationCookie.SameSite = SameSiteMode.Lax;
            o.CorrelationCookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
            o.NonceCookie.SameSite = SameSiteMode.Lax;
            o.NonceCookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
            o.Events.OnRemoteFailure = RemoteFailure;
            // The same claim types the OAuth handlers produce. The key is scoped to the issuer, so a
            // different provider configured later can never land on someone else's account.
            o.Events.OnTokenValidated = ctx =>
            {
                if (ctx.Principal?.Identity is not System.Security.Claims.ClaimsIdentity id) return Task.CompletedTask;
                var sub = id.FindFirst("sub");
                var subject = ctx.SecurityToken?.Subject is { Length: > 0 } s ? s : sub?.Value;
                var issuer = ctx.SecurityToken?.Issuer is { Length: > 0 } i ? i : sub?.Issuer;
                if (!string.IsNullOrEmpty(subject) && !string.IsNullOrEmpty(issuer))
                    id.AddClaim(new(System.Security.Claims.ClaimTypes.NameIdentifier, OidcRules.SubjectKey(issuer, subject)));
                return Task.CompletedTask;
            };
            o.Events.OnTicketReceived = ctx =>
            {
                if (ctx.Principal?.Identity is System.Security.Claims.ClaimsIdentity id)
                {
                    var name = id.FindFirst("name")?.Value ?? id.FindFirst("preferred_username")?.Value;
                    if (name is not null) id.AddClaim(new(System.Security.Claims.ClaimTypes.Name, name));
                    if (id.FindFirst("email")?.Value is { } email) id.AddClaim(new(System.Security.Claims.ClaimTypes.Email, email));
                }
                return Task.CompletedTask;
            };
        });
        auth.Services.AddOptions<OpenIdConnectOptions>(p.Scheme).Configure<OAuthCredentialStore>((o, store) =>
        {
            var c = store.Get(Oidc);
            o.Authority = c?.Authority ?? "https://oidc.unconfigured.invalid";
            o.ClientId = c?.ClientId ?? Unconfigured;
            o.ClientSecret = c?.ClientSecret ?? Unconfigured;
            o.Scope.Clear();
            foreach (var scope in OidcRules.Scopes(c?.Scopes)) o.Scope.Add(scope);
            // Only a loopback issuer in development is ever stored as http (see OidcRules.ValidIssuer).
            o.RequireHttpsMetadata = !OidcRules.IsLoopbackHttp(o.Authority);
        });
        auth.Services.AddSingleton(new ProviderOptionsReset(p.Key,
            sp => sp.GetRequiredService<IOptionsMonitorCache<OpenIdConnectOptions>>().TryRemove(p.Scheme)));
    }

    private static void Add<TOptions>(
        AuthenticationBuilder auth, string key,
        Func<AuthenticationBuilder, string, Action<TOptions>, AuthenticationBuilder> add,
        Action<TOptions>? extra = null) where TOptions : OAuthOptions
    {
        var p = Find(key)!;
        add(auth, p.Scheme, o =>
        {
            o.CallbackPath = $"/api/auth/signin-{p.Key}";
            o.SignInScheme = SignInScheme;
            // The provider sends the browser back with a top-level GET, which Lax cookies survive.
            o.CorrelationCookie.SameSite = SameSiteMode.Lax;
            o.CorrelationCookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
            o.Events.OnRemoteFailure = RemoteFailure;
            extra?.Invoke(o);
        });
        auth.Services.AddOptions<TOptions>(p.Scheme).Configure<OAuthCredentialStore>((o, store) =>
        {
            var c = store.Get(p.Key);
            o.ClientId = c?.ClientId ?? Unconfigured;
            o.ClientSecret = c?.ClientSecret ?? Unconfigured;
        });
        auth.Services.AddSingleton(new ProviderOptionsReset(p.Key,
            sp => sp.GetRequiredService<IOptionsMonitorCache<TOptions>>().TryRemove(p.Scheme)));
    }
}
