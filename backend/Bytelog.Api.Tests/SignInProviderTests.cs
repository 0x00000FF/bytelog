using System.Security.Cryptography;
using Bytelog.Api.Auth;

namespace Bytelog.Api.Tests;

/// <summary>Apple, Microsoft, LINE and Discord sign-in: what is offered, Apple's credentials, and Apple's callback.</summary>
public class SignInProviderTests
{
    [Fact]
    public void The_new_providers_are_offered_with_their_callbacks()
    {
        foreach (var key in new[] { "apple", "microsoft", "line", "discord", "reddit", "twitch", "slack", "yahoojp" })
            Assert.NotNull(ExternalProviders.Find(key));
        Assert.Equal("/api/auth/signin-apple", ExternalProviders.AppleCallbackPath);
        Assert.Equal(ExternalProviders.All.Length, ExternalProviders.All.Select(p => p.Key).Distinct().Count());
        Assert.Equal(ExternalProviders.All.Length, ExternalProviders.All.Select(p => p.Scheme).Distinct().Count());
    }

    private static string Pem(ECCurve curve)
    {
        using var ec = ECDsa.Create(curve);
        return ec.ExportPkcs8PrivateKeyPem();
    }

    [Fact]
    public void Only_an_EC_P256_PKCS8_key_is_accepted()
    {
        Assert.True(AppleRules.IsP256Key(Pem(ECCurve.NamedCurves.nistP256)));
        Assert.False(AppleRules.IsP256Key(Pem(ECCurve.NamedCurves.nistP384)));
        using var rsa = RSA.Create(2048);
        Assert.False(AppleRules.IsP256Key(rsa.ExportPkcs8PrivateKeyPem()));
        Assert.False(AppleRules.IsP256Key("-----BEGIN PRIVATE KEY-----\nnot a key\n-----END PRIVATE KEY-----"));
        using var pub = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        Assert.False(AppleRules.IsP256Key(pub.ExportSubjectPublicKeyInfoPem()), "a public key is not the private key");
        Assert.False(AppleRules.IsP256Key(Pem(ECCurve.NamedCurves.nistP256) + new string('x', AppleRules.MaxKeyLength)));
    }

    [Fact]
    public void Apple_credentials_are_checked_field_by_field()
    {
        var key = Pem(ECCurve.NamedCurves.nistP256);
        var (ok, v) = AppleRules.Validate(new("com.example.blog.signin", "abcde12345", " ab12cd34ef ", key), configured: false);
        Assert.Empty(ok);
        Assert.Equal(("com.example.blog.signin", "ABCDE12345", "AB12CD34EF"), (v.ServicesId, v.TeamId, v.KeyId));

        var (bad, _) = AppleRules.Validate(new("com example", "ABC", "TOO-LONG-KEY-ID", "nope"), configured: true);
        Assert.Equal(["apple.services_id"], bad["servicesId"]);
        Assert.Equal(["apple.team_id"], bad["teamId"]);
        Assert.Equal(["apple.key_id"], bad["keyId"]);
        Assert.Equal(["apple.private_key"], bad["privateKey"]);

        // The stored key stays when none is given, but a first setup needs one.
        Assert.Empty(AppleRules.Validate(new("com.example.blog", "ABCDE12345", "AB12CD34EF", ""), configured: true).Errors);
        Assert.Equal(["apple.private_key_required"],
            AppleRules.Validate(new("com.example.blog", "ABCDE12345", "AB12CD34EF", null), configured: false).Errors["privateKey"]);
    }
}
