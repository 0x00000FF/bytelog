using System.Text;
using Org.BouncyCastle.Bcpg;
using Org.BouncyCastle.Bcpg.OpenPgp;

namespace Bytelog.Api.Extensions;

public static class SignatureStatus
{
    public const string Unsigned = "unsigned";
    public const string Valid = "valid";
    public const string UnknownKey = "unknown_key";
    public const string Invalid = "invalid";
}

/// <summary>
/// What a package's signature says. <paramref name="KeyId"/> is the key that made it (a subkey's own
/// id when a subkey signed); <paramref name="Fingerprint"/> and <paramref name="UserIds"/> are its
/// primary key's. <paramref name="Trusted"/>: the key was found among the admin's trusted keys.
/// </summary>
public sealed record SignatureResult(string Status, string? KeyId, string? Fingerprint, IReadOnlyList<string> UserIds, bool Trusted,
    DateTimeOffset? SignedAt)
{
    public static readonly SignatureResult Unsigned = new(SignatureStatus.Unsigned, null, null, [], false, null);
}

/// <summary>A public key (ring) read from armored text: its primary key's fingerprint and user ids, armored again.</summary>
public sealed record ParsedKey(string Fingerprint, IReadOnlyList<string> UserIds, string Armored);

/// <summary>The outcome of checking a package's signature. <paramref name="Error"/> refuses the package.</summary>
/// <param name="SignerRing">The package's own key ring that verified it (to trust it when asked), or null.</param>
public sealed record SignatureCheck(SignatureResult Result, string? Error, ParsedKey? SignerRing);

/// <summary>
/// OpenPGP detached signatures over manifest.json (BouncyCastle). The key is looked for among the
/// trusted keys first, then in the package's publickey.asc. A key that has expired or been revoked,
/// or a subkey its primary key never bound, does not verify.
/// </summary>
public static class ExtensionSignature
{
    private const string KeyArmorHeader = "-----BEGIN PGP PUBLIC KEY BLOCK-----";
    private const string SignatureArmorHeader = "-----BEGIN PGP SIGNATURE-----";

    /// <param name="trusted">The trusted keys, armored.</param>
    public static SignatureCheck Verify(byte[] manifest, byte[]? signature, byte[]? publicKey, IEnumerable<string> trusted, DateTimeOffset now)
    {
        PgpPublicKeyRingBundle? packageKeys = null;
        if (publicKey is not null)
        {
            packageKeys = ReadBundle(publicKey);
            if (packageKeys is null) return new SignatureCheck(Invalid(null), "extension.key_invalid", null);
        }
        if (signature is null) return new SignatureCheck(SignatureResult.Unsigned, null, null);

        var sig = ReadSignature(signature);
        if (sig is null) return new SignatureCheck(Invalid(null), "extension.signature_invalid", null);
        var keyId = KeyIdOf(sig.KeyId);
        var signedAt = new DateTimeOffset(DateTime.SpecifyKind(sig.CreationTime, DateTimeKind.Utc));

        foreach (var armored in trusted)
        {
            var bundle = ReadBundle(Encoding.UTF8.GetBytes(armored));
            if (bundle?.GetPublicKeyRing(sig.KeyId) is { } ring)
                return Check(sig, ring, manifest, trustedKey: true, keyId, signedAt, now, packageRing: false);
        }
        if (packageKeys?.GetPublicKeyRing(sig.KeyId) is { } own)
            return Check(sig, own, manifest, trustedKey: false, keyId, signedAt, now, packageRing: true);
        return new SignatureCheck(new SignatureResult(SignatureStatus.UnknownKey, keyId, null, [], false, signedAt), null, null);
    }

    private static SignatureCheck Check(PgpSignature sig, PgpPublicKeyRing ring, byte[] manifest, bool trustedKey, string keyId,
        DateTimeOffset signedAt, DateTimeOffset now, bool packageRing)
    {
        var master = ring.GetPublicKey();
        var fingerprint = Convert.ToHexString(master.GetFingerprint());
        var userIds = UserIdsOf(master);
        var ok = false;
        try
        {
            ok = Verifies(sig, ring, manifest, now);
        }
        catch (Exception e) when (e is PgpException or IOException or InvalidOperationException or ArgumentException)
        {
            ok = false;
        }
        if (!ok)
            return new SignatureCheck(new SignatureResult(SignatureStatus.Invalid, keyId, fingerprint, userIds, trustedKey, signedAt),
                "extension.signature_invalid", null);
        return new SignatureCheck(new SignatureResult(SignatureStatus.Valid, keyId, fingerprint, userIds, trustedKey, signedAt), null,
            packageRing ? new ParsedKey(fingerprint, userIds, Armor(ring)) : null);
    }

    private static bool Verifies(PgpSignature sig, PgpPublicKeyRing ring, byte[] manifest, DateTimeOffset now)
    {
        var master = ring.GetPublicKey();
        var key = ring.GetPublicKey(sig.KeyId);
        if (key is null) return false;

        // The primary key, and the subkey when one signed: not revoked, not expired, and the subkey bound to it.
        if (IsRevoked(master, master, PgpSignature.KeyRevocation) || Expired(master, now)) return false;
        if (!key.IsMasterKey)
        {
            if (IsRevoked(key, master, PgpSignature.SubkeyRevocation) || Expired(key, now)) return false;
            var bound = false;
            foreach (var b in key.GetSignaturesOfType(PgpSignature.SubkeyBinding))
            {
                if (b.KeyId != master.KeyId) continue;
                b.InitVerify(master);
                if (b.VerifyCertification(master, key)) { bound = true; break; }
            }
            if (!bound) return false;
        }
        if (sig.CreationTime < key.CreationTime) return false;
        var expires = sig.GetHashedSubPackets()?.GetSignatureExpirationTime() ?? 0;
        if (expires > 0 && sig.CreationTime.AddSeconds(expires) < now.UtcDateTime) return false;

        byte[] data;
        if (sig.SignatureType == PgpSignature.BinaryDocument) data = manifest;
        else if (sig.SignatureType == PgpSignature.CanonicalTextDocument) data = CanonicalText(manifest);
        else return false;
        sig.InitVerify(key);
        sig.Update(data);
        return sig.Verify();
    }

    private static bool Expired(PgpPublicKey key, DateTimeOffset now)
    {
        var seconds = key.GetValidSeconds();
        return seconds > 0 && key.CreationTime.AddSeconds(seconds) < now.UtcDateTime;
    }

    private static bool IsRevoked(PgpPublicKey key, PgpPublicKey master, int type)
    {
        foreach (var r in key.GetSignaturesOfType(type))
        {
            if (r.KeyId != master.KeyId) continue;
            try
            {
                r.InitVerify(master);
                if (type == PgpSignature.KeyRevocation ? r.VerifyCertification(key) : r.VerifyCertification(master, key)) return true;
            }
            catch (PgpException)
            {
                // A revocation that does not verify revokes nothing.
            }
        }
        return false;
    }

    /// <summary>A text signature's data: line ends as CR LF (RFC 4880 §5.2.1).</summary>
    private static byte[] CanonicalText(byte[] data)
    {
        var text = Encoding.UTF8.GetString(data).Replace("\r\n", "\n").Replace('\r', '\n').Replace("\n", "\r\n");
        return Encoding.UTF8.GetBytes(text);
    }

    private static string KeyIdOf(long id) => ((ulong)id).ToString("X16");

    private static IReadOnlyList<string> UserIdsOf(PgpPublicKey master) =>
        master.GetUserIds().Select(u => Text.PlainText.Normalize(u, singleLine: true)).Where(u => u.Length > 0).Take(20).ToList();

    private static SignatureResult Invalid(string? keyId) => new(SignatureStatus.Invalid, keyId, null, [], false, null);

    private static PgpSignature? ReadSignature(byte[] bytes)
    {
        try
        {
            if (!Encoding.UTF8.GetString(bytes).TrimStart().StartsWith(SignatureArmorHeader, StringComparison.Ordinal)) return null;
            using var input = PgpUtilities.GetDecoderStream(new MemoryStream(bytes));
            var factory = new PgpObjectFactory(input);
            return factory.NextPgpObject() is PgpSignatureList { Count: > 0 } list ? list[0] : null;
        }
        catch (Exception e) when (e is PgpException or IOException or InvalidOperationException or ArgumentException or InvalidCastException)
        {
            return null;
        }
    }

    /// <summary>Public key rings from armored text, or null when it is not one (or holds none).</summary>
    private static PgpPublicKeyRingBundle? ReadBundle(byte[] bytes)
    {
        try
        {
            if (!Encoding.UTF8.GetString(bytes).TrimStart().StartsWith(KeyArmorHeader, StringComparison.Ordinal)) return null;
            using var input = PgpUtilities.GetDecoderStream(new MemoryStream(bytes));
            var bundle = new PgpPublicKeyRingBundle(input);
            return bundle.Count > 0 ? bundle : null;
        }
        catch (Exception e) when (e is PgpException or IOException or InvalidOperationException or ArgumentException or InvalidCastException)
        {
            return null;
        }
    }

    /// <summary>One public key ring, armored (what the admin adds as a trusted key); null when the text is not exactly one.</summary>
    public static ParsedKey? ParseKey(string? armored)
    {
        if (string.IsNullOrWhiteSpace(armored) || armored.Length > 1024 * 1024) return null;
        var bundle = ReadBundle(Encoding.UTF8.GetBytes(armored));
        if (bundle is not { Count: 1 }) return null;
        var ring = bundle.GetKeyRings().Single();
        var master = ring.GetPublicKey();
        return new ParsedKey(Convert.ToHexString(master.GetFingerprint()), UserIdsOf(master), Armor(ring));
    }

    private static string Armor(PgpPublicKeyRing ring)
    {
        using var ms = new MemoryStream();
        using (var armor = new ArmoredOutputStream(ms))
        {
            ring.Encode(armor);
        }
        return Encoding.ASCII.GetString(ms.ToArray());
    }
}
