using Bytelog.Api.Auth;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.DataProtection;

namespace Bytelog.Api.Tests;

public class IdentityRuleTests
{
    [Theory]
    [InlineData(true, 0, 0, true)]     // a password is left
    [InlineData(false, 1, 0, true)]    // a passkey is left
    [InlineData(false, 0, 1, true)]    // another identity is left
    [InlineData(false, 0, 0, false)]   // nothing would be left
    public void RemovingNeedsAnotherWayIn(bool hasPassword, int passkeys, int otherIdentities, bool allowed) =>
        Assert.Equal(allowed, IdentityRules.CanRemove(hasPassword, passkeys, otherIdentities));
}

public class SsoIntentTests
{
    private static readonly SsoLink Link = new("github", 42, Guid.NewGuid());

    [Fact]
    public void LinkRoundTripsThroughTheProperties()
    {
        var props = new AuthenticationProperties();
        SsoIntent.SetLink(props, Link);
        Assert.Equal(Link, SsoIntent.ReadLink(props));
    }

    [Fact]
    public void ASignInHasNoLink()
    {
        Assert.Null(SsoIntent.ReadLink(null));
        Assert.Null(SsoIntent.ReadLink(new AuthenticationProperties { RedirectUri = "/api/auth/external/github/done" }));
    }

    [Fact]
    public void AnIncompleteLinkIsNoLink()
    {
        var props = new AuthenticationProperties();
        SsoIntent.SetLink(props, Link);
        props.Items.Remove(".bytelog.sid");
        Assert.Null(SsoIntent.ReadLink(props));
    }

    [Fact]
    public void OnlyTheSessionThatAskedMayStartIt()
    {
        Assert.True(Link.StartedBy("github", 42, Link.SessionId));
        Assert.False(Link.StartedBy("github", 43, Link.SessionId));      // another account's browser
        Assert.False(Link.StartedBy("github", 42, Guid.NewGuid()));      // another session of the same account
        Assert.False(Link.StartedBy("google", 42, Link.SessionId));      // another provider
        Assert.False(Link.StartedBy("github", null, null));              // signed out
    }
}

public class LinkTicketTests
{
    private static readonly IDataProtectionProvider Protection = new EphemeralDataProtectionProvider();

    [Fact]
    public void RoundTrips()
    {
        var tickets = new LinkTickets(Protection);
        var link = new SsoLink("oidc", 7, Guid.NewGuid());
        Assert.Equal(link, tickets.Read(tickets.Issue(link)));
    }

    [Fact]
    public void RefusesAlteredOrForeignTickets()
    {
        var tickets = new LinkTickets(Protection);
        var ticket = tickets.Issue(new SsoLink("oidc", 7, Guid.NewGuid()));
        Assert.Null(tickets.Read(ticket[..^4] + (ticket[^4] == 'A' ? "BBBB" : "AAAA")));
        Assert.Null(tickets.Read("not-a-ticket"));
        Assert.Null(tickets.Read(null));
        Assert.Null(tickets.Read(new string('A', 5000)));
        // Another key ring (another server's secrets) cannot read it.
        Assert.Null(new LinkTickets(new EphemeralDataProtectionProvider()).Read(ticket));
    }

    [Fact]
    public void TwoFactorTicketsAreNotLinkTickets()
    {
        var other = Protection.CreateProtector("Bytelog.TwoFactor.v1");
        var forged = Microsoft.AspNetCore.WebUtilities.WebEncoders.Base64UrlEncode(other.Protect("7:00000000-0000-0000-0000-000000000000:oidc"u8.ToArray()));
        Assert.Null(new LinkTickets(Protection).Read(forged));
    }
}

public class OidcRuleTests
{
    private static OidcSettingsInput Input(string issuer = "https://id.example.com", string? scopes = null, string? secret = "s3cret",
        string name = "Company SSO", string clientId = "bytelog") => new(name, issuer, clientId, secret, scopes);

    [Theory]
    [InlineData("https://id.example.com", true)]
    [InlineData("https://id.example.com/realms/main", true)]
    [InlineData("http://id.example.com", false)]
    [InlineData("https://user:pw@id.example.com", false)]
    [InlineData("https://id.example.com/?x=1", false)]
    [InlineData("https://id.example.com/#x", false)]
    [InlineData("id.example.com", false)]
    [InlineData("ftp://id.example.com", false)]
    [InlineData("", false)]
    public void IssuerMustBeHttps(string issuer, bool valid) => Assert.Equal(valid, OidcRules.ValidIssuer(issuer, allowLoopbackHttp: false));

    [Theory]
    [InlineData("http://localhost:5090", true)]
    [InlineData("http://127.0.0.1:5090", true)]
    [InlineData("http://[::1]:5090", true)]
    [InlineData("http://localhost.example.com", false)]
    [InlineData("http://10.0.0.1", false)]
    public void LoopbackHttpOnlyWhenAllowed(string issuer, bool loopback)
    {
        Assert.Equal(loopback, OidcRules.ValidIssuer(issuer, allowLoopbackHttp: true));
        Assert.False(OidcRules.ValidIssuer(issuer, allowLoopbackHttp: false));
    }

    [Theory]
    [InlineData(null, "openid profile email")]
    [InlineData("  ", "openid profile email")]
    [InlineData("openid  email openid", "openid email")]
    [InlineData("openid offline_access groups", "openid offline_access groups")]
    [InlineData("profile email", null)]           // openid is required
    [InlineData("openid \"x\"", null)]            // not a scope token
    [InlineData("openid ø", null)]
    public void Scopes(string? input, string? expected) => Assert.Equal(expected, OidcRules.NormalizeScopes(input));

    [Fact]
    public void ValidSettingsAreNormalized()
    {
        var (errors, v) = OidcRules.Validate(Input(issuer: " https://id.example.com ", scopes: "openid  email"), configured: false, allowLoopbackHttp: false);
        Assert.Empty(errors);
        Assert.Equal(new OidcRules.Valid("Company SSO", "https://id.example.com", "bytelog", "s3cret", "openid email"), v);
    }

    [Fact]
    public void ANewProviderNeedsASecret()
    {
        Assert.Equal(["sns.client_secret_required"], OidcRules.Validate(Input(secret: ""), configured: false, false).Errors["clientSecret"]);
        var (errors, v) = OidcRules.Validate(Input(secret: ""), configured: true, false);
        Assert.Empty(errors);
        Assert.Null(v!.ClientSecret);   // keeps the stored one
    }

    [Fact]
    public void EachFieldReportsItsOwnCode()
    {
        var (errors, v) = OidcRules.Validate(new OidcSettingsInput("", "http://id.example.com", "has space", "a b", "email"), configured: false, false);
        Assert.Null(v);
        Assert.Equal([$"oidc.display_name|{OidcRules.MaxDisplayName}"], errors["displayName"]);
        Assert.Equal(["oidc.issuer"], errors["issuer"]);
        Assert.Equal(["sns.client_id"], errors["clientId"]);
        Assert.Equal(["sns.client_secret"], errors["clientSecret"]);
        Assert.Equal(["oidc.scopes"], errors["scopes"]);
        Assert.True(OidcRules.Validate(Input(name: new string('가', 41)), false, false).Errors.ContainsKey("displayName"));
    }

    [Fact]
    public void SubjectsAreScopedToTheirIssuer() =>
        Assert.NotEqual(OidcRules.SubjectKey("https://a.example", "1"), OidcRules.SubjectKey("https://b.example", "1"));
}

public class SsoRedirectTests
{
    [Fact]
    public void SecurityPageCarriesTheOutcome()
    {
        Assert.Equal("/me/security?sso=linked", ExternalAuthEndpoints.SecurityPage(null));
        Assert.Equal("/me/security?sso_error=sso.taken", ExternalAuthEndpoints.SecurityPage("sso.taken"));
    }

    [Theory]
    [InlineData("/e/abc", "/e/abc")]
    [InlineData("//evil.example", "/")]
    [InlineData("https://evil.example", "/")]
    [InlineData("/\\evil.example", "/")]
    [InlineData("/\t/evil.example", "/")]
    [InlineData("/\n/evil.example", "/")]
    [InlineData("/a\\b", "/")]
    [InlineData("/me/security?sso=linked", "/me/security?sso=linked")]
    [InlineData(null, "/")]
    public void ReturnUrlsStayOnTheSite(string? url, string expected) => Assert.Equal(expected, ExternalAuthEndpoints.SafeReturnUrl(url));
}
