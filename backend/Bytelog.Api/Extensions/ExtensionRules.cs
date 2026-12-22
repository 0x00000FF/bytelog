using System.Globalization;

namespace Bytelog.Api.Extensions;

/// <summary>What installing a package does to the installed one of the same kind and id.</summary>
public enum SameVersion
{
    /// <summary>Nothing of that version is installed: install it.</summary>
    New,
    /// <summary>That very package is installed: nothing changes.</summary>
    Unchanged,
    /// <summary>Another package with that version is installed: refused (extension.same_version).</summary>
    Conflict,
}

/// <summary>
/// Rules for installing and serving packages that need nothing but what is installed: ids that are
/// not free, what a new version switches off, who may have a file.
/// </summary>
public static class ExtensionRules
{
    /// <summary>Ids of the core's own names (elements, attributes, ids, routes) that no package may take.</summary>
    public static readonly IReadOnlySet<string> ReservedIds = new HashSet<string>(StringComparer.Ordinal)
    {
        "bytelog", "bytedefault", "external", "t", "ref", "site", "theme", "layout", "plugin", "install", "admin", "api", "h", "b",
    };

    public const string ReservedPrefix = "bytelog-";

    public static bool IsReservedId(string id) => ReservedIds.Contains(id) || id.StartsWith(ReservedPrefix, StringComparison.Ordinal);

    /// <summary>
    /// Whether a package's id (and a plugin's element names) may be installed beside what is:
    /// "extension.reserved_id", "extension.id_conflict" (a package of the other kind has the id) or
    /// "extension.tag_conflict" (a custom element of one would fall in the other's names); null when free.
    /// A theme's widget elements are named after the theme, so theme ids count as element prefixes too.
    /// </summary>
    public static string? IdError(ExtensionManifest m, IEnumerable<InstalledExtension> installed)
    {
        if (IsReservedId(m.Id)) return "extension.reserved_id";
        var others = installed.Where(e => !(e.Kind == m.Kind && e.Id == m.Id)).ToList();
        if (others.Any(e => e.Id == m.Id)) return "extension.id_conflict";

        static IEnumerable<string> Tags(ExtensionManifest x) => x.Blocks.SelectMany(b => new[] { b.View, b.Editor });
        var mine = Tags(m).ToList();
        foreach (var other in others)
        {
            if (mine.Any(t => t.StartsWith(other.Id + "-", StringComparison.Ordinal))) return "extension.tag_conflict";
            if (Tags(other.Manifest).Any(t => t.StartsWith(m.Id + "-", StringComparison.Ordinal))) return "extension.tag_conflict";
        }
        return null;
    }

    /// <summary>A package against the installed one: is it the version installed, and then the same package?</summary>
    /// <param name="installedSha256">The installed manifest's SHA-256; null when it was not kept (taken as another package).</param>
    public static SameVersion CompareVersion(string? installedVersion, string? installedSha256, string version, string sha256)
    {
        if (installedVersion is null || installedVersion != version) return SameVersion.New;
        return installedSha256 is not null && string.Equals(installedSha256, sha256, StringComparison.Ordinal)
            ? SameVersion.Unchanged
            : SameVersion.Conflict;
    }

    /// <summary>Who signed: the primary key's fingerprint, the key id when the key is unknown, null when unsigned.</summary>
    public static string? SignerOf(SignatureResult? s) => s switch
    {
        null => null,
        { Status: SignatureStatus.Unsigned } => null,
        { Fingerprint: { } fp } => "fp:" + fp,
        { KeyId: { } id } => "key:" + id,
        _ => null,
    };

    /// <summary>
    /// Whether installing a package switches the installed one off: it is on, and the signer changes
    /// (signed or not included), or a theme gains a script, or a plugin's main module changes and its
    /// new signer is not a trusted key.
    /// </summary>
    /// <param name="installedMainSha256">The SHA-256 of the installed plugin's main module.</param>
    /// <param name="signature">The package's signature, its trust as it is now.</param>
    /// <param name="mainSha256">The SHA-256 of the package's main module.</param>
    public static bool Disables(InstalledExtension? installed, string? installedMainSha256, ExtensionManifest m, SignatureResult signature,
        string? mainSha256)
    {
        if (installed is not { Enabled: true }) return false;
        if (SignerOf(installed.Signature) != SignerOf(signature)) return true;
        if (m.IsTheme) return installed.Manifest.Script is null && m.Script is not null;
        var trusted = signature is { Status: SignatureStatus.Valid, Trusted: true };
        return installedMainSha256 != mainSha256 && !trusted;
    }

    /// <summary>A signature with its trust as it is now: valid, by a key among the trusted keys.</summary>
    public static SignatureResult? WithTrust(SignatureResult? s, IReadOnlySet<string> trustedFingerprints) =>
        s is null ? null : s with { Trusted = s is { Status: SignatureStatus.Valid, Fingerprint: { } fp } && trustedFingerprints.Contains(fp) };

    /// <summary>
    /// Whether anyone may have the files of a version: it is the installed one, safe mode is off, and the
    /// extension is on (the theme in use, a plugin switched on). Otherwise only an admin has them, uncached.
    /// </summary>
    public static bool IsPublic(InstalledExtension? e, string version, bool safeMode) =>
        e is not null && !safeMode && e.Version == version && e.Enabled;

    /// <summary>Semantic version order (MAJOR.MINOR.PATCH, a pre-release before its release).</summary>
    public static int CompareSemVer(string a, string b)
    {
        var (coreA, preA) = Split(a);
        var (coreB, preB) = Split(b);
        for (var i = 0; i < 3; i++)
        {
            var c = coreA[i].CompareTo(coreB[i]);
            if (c != 0) return c;
        }
        if (preA is null || preB is null) return preA is null ? (preB is null ? 0 : 1) : -1;
        var pa = preA.Split('.');
        var pb = preB.Split('.');
        for (var i = 0; i < Math.Min(pa.Length, pb.Length); i++)
        {
            var na = long.TryParse(pa[i], NumberStyles.None, CultureInfo.InvariantCulture, out var x);
            var nb = long.TryParse(pb[i], NumberStyles.None, CultureInfo.InvariantCulture, out var y);
            var c = na && nb ? x.CompareTo(y) : na ? -1 : nb ? 1 : string.CompareOrdinal(pa[i], pb[i]);
            if (c != 0) return Math.Sign(c);
        }
        return pa.Length.CompareTo(pb.Length);

        static (long[] Core, string? Pre) Split(string v)
        {
            var dash = v.IndexOf('-');
            var core = (dash < 0 ? v : v[..dash]).Split('.')
                .Select(p => long.TryParse(p, NumberStyles.None, CultureInfo.InvariantCulture, out var n) ? n : 0).ToList();
            while (core.Count < 3) core.Add(0);
            return (core.Take(3).ToArray(), dash < 0 ? null : v[(dash + 1)..]);
        }
    }

    public static bool IsDowngrade(string installed, string version) => CompareSemVer(version, installed) < 0;
}
