using System.Security.Cryptography;
using System.Text;
using Konscious.Security.Cryptography;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.Security;

public sealed class Argon2idOptions
{
    public const string Section = "Security:Argon2id";

    /// <summary>Memory cost in KiB. OWASP minimum: 19 MiB (19456 KiB) with t=2, p=1.</summary>
    public int MemoryKiB { get; set; } = 19_456;
    public int Iterations { get; set; } = 2;
    public int Parallelism { get; set; } = 1;
    public int SaltBytes { get; set; } = 16;
    public int HashBytes { get; set; } = 32;
}

public enum PasswordVerification
{
    Failed,
    Success,
    /// <summary>Correct password, but stored hash uses outdated parameters.</summary>
    SuccessRehashNeeded,
}

public interface IPasswordHasher
{
    string Hash(string password);
    PasswordVerification Verify(string password, string encodedHash);
    /// <summary>Burns the same CPU/memory as a real verify, to keep timing uniform for unknown users.</summary>
    void VerifyDummy(string password);
}

/// <summary>
/// Argon2id hasher producing PHC strings:
/// <c>$argon2id$v=19$m=19456,t=2,p=1$&lt;b64 salt&gt;$&lt;b64 hash&gt;</c> (unpadded standard base64).
/// </summary>
public sealed class Argon2idPasswordHasher : IPasswordHasher
{
    private const int Version = 0x13; // 19
    private readonly Argon2idOptions _opt;
    private readonly string _dummyHash;

    public Argon2idPasswordHasher(IOptions<Argon2idOptions> options)
    {
        _opt = options.Value;
        if (_opt.MemoryKiB < 8 * _opt.Parallelism) throw new ArgumentException("MemoryKiB must be >= 8 * Parallelism");
        if (_opt.Iterations < 1 || _opt.Parallelism < 1) throw new ArgumentException("Iterations and Parallelism must be >= 1");
        if (_opt.SaltBytes < 16 || _opt.HashBytes < 16) throw new ArgumentException("SaltBytes and HashBytes must be >= 16");

        _dummyHash = Hash(Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)));
    }

    public string Hash(string password)
    {
        ArgumentNullException.ThrowIfNull(password);
        var salt = RandomNumberGenerator.GetBytes(_opt.SaltBytes);
        var hash = Compute(password, salt, _opt.MemoryKiB, _opt.Iterations, _opt.Parallelism, _opt.HashBytes);
        return $"$argon2id$v={Version}$m={_opt.MemoryKiB},t={_opt.Iterations},p={_opt.Parallelism}" +
               $"${B64Encode(salt)}${B64Encode(hash)}";
    }

    public PasswordVerification Verify(string password, string encodedHash)
    {
        ArgumentNullException.ThrowIfNull(password);
        if (!TryParse(encodedHash, out var p)) return PasswordVerification.Failed;

        var actual = Compute(password, p.Salt, p.MemoryKiB, p.Iterations, p.Parallelism, p.Hash.Length);
        if (!CryptographicOperations.FixedTimeEquals(actual, p.Hash)) return PasswordVerification.Failed;

        var outdated = p.MemoryKiB != _opt.MemoryKiB || p.Iterations != _opt.Iterations ||
                       p.Parallelism != _opt.Parallelism || p.Hash.Length != _opt.HashBytes ||
                       p.Salt.Length != _opt.SaltBytes;
        return outdated ? PasswordVerification.SuccessRehashNeeded : PasswordVerification.Success;
    }

    public void VerifyDummy(string password) => _ = Verify(password, _dummyHash);

    private static byte[] Compute(string password, byte[] salt, int memoryKiB, int iterations, int parallelism, int length)
    {
        var pwBytes = Encoding.UTF8.GetBytes(password);
        try
        {
            var argon = new Argon2id(pwBytes)
            {
                Salt = salt,
                MemorySize = memoryKiB,
                Iterations = iterations,
                DegreeOfParallelism = parallelism,
            };
            return argon.GetBytes(length);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(pwBytes);
        }
    }

    private readonly record struct Parsed(int MemoryKiB, int Iterations, int Parallelism, byte[] Salt, byte[] Hash);

    private static bool TryParse(string? encoded, out Parsed result)
    {
        result = default;
        if (string.IsNullOrEmpty(encoded)) return false;

        // "", "argon2id", "v=19", "m=..,t=..,p=..", salt, hash
        var parts = encoded.Split('$');
        if (parts.Length != 6 || parts[0].Length != 0 || parts[1] != "argon2id" || parts[2] != $"v={Version}")
            return false;

        int m = 0, t = 0, p = 0;
        foreach (var kv in parts[3].Split(','))
        {
            var eq = kv.IndexOf('=');
            if (eq <= 0 || !int.TryParse(kv.AsSpan(eq + 1), out var v) || v <= 0) return false;
            switch (kv[..eq])
            {
                case "m": m = v; break;
                case "t": t = v; break;
                case "p": p = v; break;
                default: return false;
            }
        }
        // Refuse absurd parameters from a tampered row (DoS guard): 1 GiB, 64 passes, 64 lanes.
        if (m == 0 || t == 0 || p == 0 || m > 1_048_576 || t > 64 || p > 64 || m < 8 * p) return false;

        if (!TryB64Decode(parts[4], out var salt) || salt.Length < 8) return false;
        if (!TryB64Decode(parts[5], out var hash) || hash.Length < 16 || hash.Length > 128) return false;

        result = new Parsed(m, t, p, salt, hash);
        return true;
    }

    private static string B64Encode(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=');

    private static bool TryB64Decode(string s, out byte[] bytes)
    {
        bytes = [];
        var padded = (s.Length % 4) switch { 2 => s + "==", 3 => s + "=", 0 => s, _ => null };
        if (padded is null) return false;
        try { bytes = Convert.FromBase64String(padded); return true; }
        catch (FormatException) { return false; }
    }
}
