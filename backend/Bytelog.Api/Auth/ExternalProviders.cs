using AspNet.Security.OAuth.GitHub;
using AspNet.Security.OAuth.KakaoTalk;
using AspNet.Security.OAuth.LinkedIn;
using AspNet.Security.OAuth.Naver;
using AspNet.Security.OAuth.Twitter;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Facebook;
using Microsoft.AspNetCore.Authentication.Google;
using Microsoft.AspNetCore.Authentication.OAuth;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.Auth;

/// <summary>
/// SNS sign-in for commenters. An admin enters each OAuth app's credentials and chooses which
/// configured providers to offer. Each provider's redirect URI is https://{site}/api/auth/signin-{key}.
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
    ];

    public static Provider? Find(string key) => All.FirstOrDefault(p => p.Key == key);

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
        return auth;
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
            o.Events.OnRemoteFailure = ctx =>
            {
                ctx.Response.Redirect("/login?error=external");
                ctx.HandleResponse();
                return Task.CompletedTask;
            };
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
