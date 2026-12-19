using AspNet.Security.OAuth.GitHub;
using AspNet.Security.OAuth.KakaoTalk;
using AspNet.Security.OAuth.LinkedIn;
using AspNet.Security.OAuth.Naver;
using AspNet.Security.OAuth.Twitter;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Facebook;
using Microsoft.AspNetCore.Authentication.Google;
using Microsoft.AspNetCore.Authentication.OAuth;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.Auth;

/// <summary>
/// SNS and OpenID Connect sign-in. An admin enters each OAuth app's credentials and chooses which
/// configured providers to offer for comments and for signing in to accounts. Each provider's
/// redirect URI is https://{site}/api/auth/signin-{key}.
/// </summary>
public static class ExternalProviders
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
        new(Oidc, "Oidc", "OpenID Connect"),
    ];

    /// <summary>The generic OpenID Connect provider: its issuer and name are set by an admin.</summary>
    public const string Oidc = "oidc";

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
        AddOpenIdConnect(auth);
        return auth;
    }

    /// <summary>
    /// The generic OpenID Connect provider: authorization code flow with PKCE, the answer in the query
    /// (a cross-site form POST would carry neither the Lax correlation cookie nor the CSRF header).
    /// Issuer, client and scopes come from <see cref="OAuthCredentialStore"/>; the discovery document is
    /// fetched again whenever they change.
    /// </summary>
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
