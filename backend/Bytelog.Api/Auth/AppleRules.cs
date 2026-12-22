using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace Bytelog.Api.Auth;

/// <param name="PrivateKey">The .p8 file's text (PKCS #8 PEM); empty keeps the stored key.</param>
public sealed record AppleCredentialInput(string? ServicesId, string? TeamId, string? KeyId, string? PrivateKey);

/// <summary>
/// Sign in with Apple's credentials as an admin enters them: the Services ID (the client id), the
/// developer team and the key id, and the private key Apple issued (an EC P-256 key in a .p8 file),
/// which never leaves the server once stored.
/// </summary>
public static partial class AppleRules
{
    public const int MaxKeyLength = 4096;

    [GeneratedRegex("^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$")]
    private static partial Regex ServicesIdPattern();
    [GeneratedRegex("^[A-Z0-9]{10}$")]
    private static partial Regex IdPattern();

    /// <summary>The errors (field → code) and the normalized values; Key is null when the stored one stays.</summary>
    public static (Dictionary<string, string[]> Errors, (string ServicesId, string TeamId, string KeyId, string? Key) Value)
        Validate(AppleCredentialInput input, bool configured)
    {
        var errors = new Dictionary<string, string[]>();
        var servicesId = input.ServicesId?.Trim() ?? "";
        var teamId = input.TeamId?.Trim().ToUpperInvariant() ?? "";
        var keyId = input.KeyId?.Trim().ToUpperInvariant() ?? "";
        var key = string.IsNullOrWhiteSpace(input.PrivateKey) ? null : input.PrivateKey.Trim();
        if (!ServicesIdPattern().IsMatch(servicesId)) errors["servicesId"] = ["apple.services_id"];
        if (!IdPattern().IsMatch(teamId)) errors["teamId"] = ["apple.team_id"];
        if (!IdPattern().IsMatch(keyId)) errors["keyId"] = ["apple.key_id"];
        if (key is null)
        {
            if (!configured) errors["privateKey"] = ["apple.private_key_required"];
        }
        else if (!IsP256Key(key))
        {
            errors["privateKey"] = ["apple.private_key"];
        }
        return (errors, (servicesId, teamId, keyId, key));
    }

    /// <summary>A PKCS #8 PEM holding an EC private key on P-256, the only kind Apple issues and signs with.</summary>
    public static bool IsP256Key(string pem)
    {
        if (pem.Length > MaxKeyLength || !pem.Contains("-----BEGIN PRIVATE KEY-----", StringComparison.Ordinal)) return false;
        try
        {
            using var ec = ECDsa.Create();
            ec.ImportFromPem(pem);
            var p = ec.ExportParameters(includePrivateParameters: true);
            return p.D is { Length: 32 } && ec.KeySize == 256 && p.Curve.Oid.Value == ECCurve.NamedCurves.nistP256.Oid.Value;
        }
        catch (Exception e) when (e is ArgumentException or CryptographicException)
        {
            return false;
        }
    }
}
