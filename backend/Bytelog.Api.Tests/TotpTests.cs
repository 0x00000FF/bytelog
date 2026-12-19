using System.Text;
using Bytelog.Api.Security;

namespace Bytelog.Api.Tests;

public class TotpTests
{
    // RFC 6238 appendix B, SHA-1 seed; the last six digits of the eight-digit vectors.
    private static readonly byte[] Seed = Encoding.ASCII.GetBytes("12345678901234567890");

    [Theory]
    [InlineData(59, "287082")]
    [InlineData(1111111109, "081804")]
    [InlineData(1111111111, "050471")]
    [InlineData(1234567890, "005924")]
    [InlineData(2000000000, "279037")]
    public void Matches_rfc6238_vectors(long unix, string code) =>
        Assert.Equal(code, Totp.Code(Seed, Totp.StepAt(DateTimeOffset.FromUnixTimeSeconds(unix))));

    [Fact]
    public void Accepts_one_step_either_side_and_no_further()
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(1_700_000_000);
        var step = Totp.StepAt(now);
        Assert.Equal(step - 1, Totp.Verify(Seed, Totp.Code(Seed, step - 1), now, null));
        Assert.Equal(step + 1, Totp.Verify(Seed, Totp.Code(Seed, step + 1), now, null));
        Assert.Null(Totp.Verify(Seed, Totp.Code(Seed, step - 2), now, null));
        Assert.Null(Totp.Verify(Seed, Totp.Code(Seed, step + 2), now, null));
    }

    [Fact]
    public void A_code_works_once()
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(1_700_000_000);
        var code = Totp.Code(Seed, Totp.StepAt(now));
        var step = Totp.Verify(Seed, code, now, null);
        Assert.NotNull(step);
        Assert.Null(Totp.Verify(Seed, code, now, step));
    }

    [Fact]
    public void Ignores_spaces_in_codes_and_rejects_other_lengths()
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(1_700_000_000);
        var code = Totp.Code(Seed, Totp.StepAt(now));
        Assert.NotNull(Totp.Verify(Seed, $"{code[..3]} {code[3..]}", now, null));
        Assert.Null(Totp.Verify(Seed, code[..5], now, null));
    }

    [Fact]
    public void Base32_round_trips_and_matches_known_text()
    {
        Assert.Equal("JBSWY3DPEHPK3PXP", Base32.Encode(Encoding.ASCII.GetBytes("Hello!").Concat(new byte[] { 0xDE, 0xAD, 0xBE, 0xEF }).ToArray()));
        var secret = Totp.NewSecret();
        Assert.Equal(secret, Base32.Decode(Base32.Encode(secret).ToLowerInvariant()));
    }

    [Fact]
    public void Uri_names_issuer_and_account()
    {
        var uri = Totp.Uri("내 블로그", "owner", Seed);
        Assert.StartsWith("otpauth://totp/", uri);
        Assert.Contains($"secret={Base32.Encode(Seed)}", uri);
        Assert.Contains("issuer=%EB%82%B4%20%EB%B8%94%EB%A1%9C%EA%B7%B8", uri);
    }

    [Fact]
    public void Recovery_codes_are_distinct_and_forgiving_when_typed()
    {
        var codes = RecoveryCodes.Generate();
        Assert.Equal(RecoveryCodes.Count, codes.Distinct().Count());
        Assert.All(codes, c => Assert.Matches("^[a-z2-9]{5}-[a-z2-9]{5}$", c));
        Assert.Equal(RecoveryCodes.Hash(codes[0]), RecoveryCodes.Hash(" " + codes[0].ToUpperInvariant().Replace("-", " ") + " "));
        Assert.True(RecoveryCodes.LooksLikeOne(codes[0]));
        Assert.False(RecoveryCodes.LooksLikeOne("123456"));
    }
}
