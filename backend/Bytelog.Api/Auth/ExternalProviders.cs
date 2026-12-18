using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.OAuth;

namespace Bytelog.Api.Auth;

/// <summary>
/// SNS sign-in for commenters. A provider can be offered only when its OAuth app is configured
/// (Authentication:External:{key}:ClientId / ClientSecret); admins then choose which configured
/// providers to show. Each provider's redirect URI is https://{site}/api/auth/signin-{key}.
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

    public static bool IsConfigured(IConfiguration config, string key) =>
        !string.IsNullOrWhiteSpace(config[$"Authentication:External:{key}:ClientId"])
        && !string.IsNullOrWhiteSpace(config[$"Authentication:External:{key}:ClientSecret"]);

    public static AuthenticationBuilder AddExternalProviders(this AuthenticationBuilder auth, IConfiguration config)
    {
        foreach (var p in All.Where(p => IsConfigured(config, p.Key)))
        {
            void Configure(OAuthOptions o)
            {
                o.ClientId = config[$"Authentication:External:{p.Key}:ClientId"]!;
                o.ClientSecret = config[$"Authentication:External:{p.Key}:ClientSecret"]!;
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
            }

            _ = p.Key switch
            {
                "naver" => auth.AddNaver(p.Scheme, o => Configure(o)),
                "kakao" => auth.AddKakaoTalk(p.Scheme, o => Configure(o)),
                "linkedin" => auth.AddLinkedIn(p.Scheme, o => Configure(o)),
                "x" => auth.AddTwitter(p.Scheme, o => Configure(o)),
                "google" => auth.AddGoogle(p.Scheme, o => Configure(o)),
                "github" => auth.AddGitHub(p.Scheme, o => { Configure(o); o.Scope.Add("user:email"); }),
                "facebook" => auth.AddFacebook(p.Scheme, o => Configure(o)),
                _ => auth,
            };
        }
        return auth;
    }
}
