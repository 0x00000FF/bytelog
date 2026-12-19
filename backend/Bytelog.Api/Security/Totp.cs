using System.Security.Cryptography;
using System.Text;

namespace Bytelog.Api.Security;

/// <summary>
/// RFC 6238 time-based one-time passwords (HMAC-SHA1, 30-second steps, 6 digits) — what
/// authenticator apps expect. A code is accepted one step either side of now, and only for a step
/// later than the last one accepted, so it cannot be replayed.
/// </summary>
public static class Totp
{
    public const int Digits = 6;
    public const int StepSeconds = 30;
    public const int SecretBytes = 20;

    public static byte[] NewSecret() => RandomNumberGenerator.GetBytes(SecretBytes);

    public static long StepAt(DateTimeOffset at) => at.ToUnixTimeSeconds() / StepSeconds;

    public static string Code(byte[] secret, long step)
    {
        Span<byte> counter = stackalloc byte[8];
        System.Buffers.Binary.BinaryPrimitives.WriteInt64BigEndian(counter, step);
        Span<byte> hash = stackalloc byte[20];
        HMACSHA1.HashData(secret, counter, hash);
        var offset = hash[^1] & 0x0f;
        var value = ((hash[offset] & 0x7f) << 24) | (hash[offset + 1] << 16) | (hash[offset + 2] << 8) | hash[offset + 3];
        return (value % 1_000_000).ToString("D6");
    }

    /// <summary>The step <paramref name="code"/> belongs to, if it is valid now and newer than <paramref name="lastStep"/>.</summary>
    public static long? Verify(byte[] secret, string code, DateTimeOffset now, long? lastStep)
    {
        code = new string(code.Where(char.IsAsciiDigit).ToArray());
        if (code.Length != Digits) return null;
        var current = StepAt(now);
        for (var s = current - 1; s <= current + 1; s++)
        {
            if (lastStep is { } last && s <= last) continue;
            if (CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(Code(secret, s)), Encoding.ASCII.GetBytes(code)))
                return s;
        }
        return null;
    }

    /// <summary>otpauth:// URI for authenticator apps (and the QR code).</summary>
    public static string Uri(string issuer, string account, byte[] secret) =>
        $"otpauth://totp/{System.Uri.EscapeDataString(issuer)}:{System.Uri.EscapeDataString(account)}" +
        $"?secret={Base32.Encode(secret)}&issuer={System.Uri.EscapeDataString(issuer)}&algorithm=SHA1&digits={Digits}&period={StepSeconds}";
}

/// <summary>RFC 4648 base32 without padding (how TOTP secrets are shown and typed).</summary>
public static class Base32
{
    private const string Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

    public static string Encode(ReadOnlySpan<byte> data)
    {
        var sb = new StringBuilder((data.Length * 8 + 4) / 5);
        int buffer = 0, bits = 0;
        foreach (var b in data)
        {
            buffer = (buffer << 8) | b;
            bits += 8;
            while (bits >= 5)
            {
                sb.Append(Alphabet[(buffer >> (bits - 5)) & 31]);
                bits -= 5;
            }
        }
        if (bits > 0) sb.Append(Alphabet[(buffer << (5 - bits)) & 31]);
        return sb.ToString();
    }

    public static byte[] Decode(string text)
    {
        var clean = text.Trim().TrimEnd('=').Replace(" ", "").ToUpperInvariant();
        var output = new List<byte>(clean.Length * 5 / 8);
        int buffer = 0, bits = 0;
        foreach (var c in clean)
        {
            var v = Alphabet.IndexOf(c);
            if (v < 0) throw new FormatException("Not base32.");
            buffer = (buffer << 5) | v;
            bits += 5;
            if (bits >= 8)
            {
                output.Add((byte)((buffer >> (bits - 8)) & 0xff));
                bits -= 8;
            }
        }
        return output.ToArray();
    }
}

/// <summary>One-time recovery codes: "abcde-fghij" (50 bits each), stored as SHA-256.</summary>
public static class RecoveryCodes
{
    public const int Count = 10;
    private const string Alphabet = "abcdefghijkmnpqrstuvwxyz23456789";   // no l, o, 0, 1

    public static string[] Generate() => Enumerable.Range(0, Count).Select(_ =>
    {
        var chars = RandomNumberGenerator.GetItems<char>(Alphabet, 10);
        return $"{new string(chars, 0, 5)}-{new string(chars, 5, 5)}";
    }).ToArray();

    /// <summary>Case, spaces and the dash don't matter when typed back.</summary>
    public static byte[] Hash(string code) =>
        SHA256.HashData(Encoding.ASCII.GetBytes(new string(code.ToLowerInvariant().Where(char.IsAsciiLetterOrDigit).ToArray())));

    public static bool LooksLikeOne(string code) =>
        code.Count(char.IsAsciiLetterOrDigit) == 10 && !code.All(c => char.IsAsciiDigit(c) || c is ' ' or '-');
}
