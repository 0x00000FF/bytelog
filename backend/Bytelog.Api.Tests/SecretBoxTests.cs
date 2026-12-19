using System.Security.Cryptography;
using System.Text;
using Bytelog.Api.Security;

namespace Bytelog.Api.Tests;

public class SecretBoxTests
{
    private static readonly SecretBox Box = new(RandomNumberGenerator.GetBytes(32));

    [Fact]
    public void RoundTrips()
    {
        var sealedValue = Box.Seal("client-secret"u8, "bytelog:oauth:github");
        Assert.Equal("client-secret", Encoding.UTF8.GetString(Box.Open(sealedValue, "bytelog:oauth:github")));
    }

    [Fact]
    public void DoesNotContainThePlaintext()
    {
        var sealedValue = Box.Seal("client-secret"u8, "a");
        Assert.DoesNotContain("client-secret", Encoding.UTF8.GetString(sealedValue));
    }

    [Fact]
    public void UsesAFreshNonceEachTime() =>
        Assert.NotEqual(Box.Seal("x"u8, "a"), Box.Seal("x"u8, "a"));

    [Fact]
    public void RejectsAnotherRowsAad() =>
        Assert.ThrowsAny<CryptographicException>(() => Box.Open(Box.Seal("x"u8, "bytelog:oauth:github"), "bytelog:oauth:google"));

    [Fact]
    public void RejectsAnotherKey() =>
        Assert.ThrowsAny<CryptographicException>(() => new SecretBox(RandomNumberGenerator.GetBytes(32)).Open(Box.Seal("x"u8, "a"), "a"));

    [Fact]
    public void RejectsTampering()
    {
        var sealedValue = Box.Seal("secret"u8, "a");
        sealedValue[^1] ^= 1;
        Assert.ThrowsAny<CryptographicException>(() => Box.Open(sealedValue, "a"));
    }

    [Fact]
    public void RejectsUnknownVersion()
    {
        var sealedValue = Box.Seal("secret"u8, "a");
        sealedValue[0] = 2;
        Assert.ThrowsAny<CryptographicException>(() => Box.Open(sealedValue, "a"));
    }

    [Fact]
    public void RequiresA256BitKey() =>
        Assert.Throws<ArgumentException>(() => new SecretBox(new byte[16]));
}
