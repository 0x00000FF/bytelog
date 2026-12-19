using System.Security.Cryptography;
using System.Text;

namespace Bytelog.Api.Security;

/// <summary>
/// AES-256-GCM for secrets kept in the database (OAuth client secrets). The key never goes into the
/// database: it comes from Secrets:Key (base64, 32 bytes) or, when that is not set, from a key file
/// (Secrets:KeyPath, default storage/secret.key) that is created on first use with owner-only
/// permissions. A database dump alone therefore does not reveal the secrets.
/// Layout: version (1) | nonce (12) | tag (16) | ciphertext. The AAD ties a value to its row.
/// </summary>
public sealed class SecretBox
{
    private const byte Version = 1;
    private const int NonceSize = 12;
    private const int TagSize = 16;
    private readonly byte[] _key;

    public SecretBox(byte[] key)
    {
        if (key.Length != 32) throw new ArgumentException("The key must be 32 bytes.", nameof(key));
        _key = key;
    }

    public static SecretBox FromConfiguration(IConfiguration config, IHostEnvironment env)
    {
        if (config["Secrets:Key"] is { Length: > 0 } b64) return new SecretBox(Convert.FromBase64String(b64));
        return new SecretBox(LoadOrCreateKeyFile(KeyPathOf(config, env)!));
    }

    /// <summary>The key file (Secrets:KeyPath), or null when the key comes from Secrets:Key instead.</summary>
    internal static string? KeyPathOf(IConfiguration config, IHostEnvironment env) =>
        config["Secrets:Key"] is { Length: > 0 } ? null
            : Path.GetFullPath(Path.Combine(env.ContentRootPath, config["Secrets:KeyPath"] ?? "storage/secret.key"));

    /// <summary>The key itself, for a backup of the site (a backup without it could not open the sealed values).</summary>
    internal byte[] ExportKey() => (byte[])_key.Clone();

    /// <summary>Puts a key file in place at once (owner-only), replacing any there: a new install, or a restored site's key.</summary>
    internal static void WriteKeyFile(string path, ReadOnlySpan<byte> key)
    {
        if (key.Length != 32) throw new ArgumentException("The key must be 32 bytes.", nameof(key));
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temp = path + ".tmp-" + Guid.NewGuid().ToString("N");
        var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
        if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        try
        {
            using (var w = new StreamWriter(temp, Encoding.ASCII, options)) w.Write(Convert.ToBase64String(key));
            File.Move(temp, path, overwrite: true);
        }
        finally
        {
            if (File.Exists(temp)) File.Delete(temp);
        }
    }

    public byte[] Seal(ReadOnlySpan<byte> plaintext, string aad)
    {
        var output = new byte[1 + NonceSize + TagSize + plaintext.Length];
        output[0] = Version;
        var nonce = output.AsSpan(1, NonceSize);
        RandomNumberGenerator.Fill(nonce);
        using var gcm = new AesGcm(_key, TagSize);
        gcm.Encrypt(nonce, plaintext, output.AsSpan(1 + NonceSize + TagSize), output.AsSpan(1 + NonceSize, TagSize), Encoding.UTF8.GetBytes(aad));
        return output;
    }

    /// <exception cref="CryptographicException">Wrong key, wrong AAD, or the value was altered.</exception>
    public byte[] Open(ReadOnlySpan<byte> sealedValue, string aad)
    {
        if (sealedValue.Length < 1 + NonceSize + TagSize || sealedValue[0] != Version)
            throw new CryptographicException("Unknown sealed value format.");
        var plaintext = new byte[sealedValue.Length - 1 - NonceSize - TagSize];
        using var gcm = new AesGcm(_key, TagSize);
        gcm.Decrypt(sealedValue.Slice(1, NonceSize), sealedValue[(1 + NonceSize + TagSize)..],
            sealedValue.Slice(1 + NonceSize, TagSize), plaintext, Encoding.UTF8.GetBytes(aad));
        return plaintext;
    }

    private static byte[] LoadOrCreateKeyFile(string path)
    {
        if (!File.Exists(path))
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            var key = RandomNumberGenerator.GetBytes(32);
            var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
            if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            try
            {
                using var w = new StreamWriter(path, Encoding.ASCII, options);
                w.Write(Convert.ToBase64String(key));
                return key;
            }
            catch (IOException) when (File.Exists(path)) { /* another process created it first */ }
        }
        var stored = Convert.FromBase64String(File.ReadAllText(path).Trim());
        return stored.Length == 32 ? stored : throw new InvalidOperationException($"{path} does not hold a 32-byte key.");
    }
}
