using System.Text.RegularExpressions;

namespace Bytelog.Api.Maintenance;

/// <summary>A table in the backup and the columns its data has, in order (COPY binary needs them).</summary>
public sealed record BackupTable(string Name, string[] Columns);

/// <summary>
/// The first record: what the backup is, so a restore can refuse it (a newer schema, say) before
/// reading any data.
/// </summary>
/// <param name="Migrations">Every migration the site had applied, oldest first; the last is <paramref name="SchemaVersion"/>.</param>
/// <param name="Thumbnails">Post thumbnails are in it (otherwise the restored site makes them again).</param>
public sealed record BackupPreamble(
    int Format, DateTimeOffset CreatedAt, string SiteName, string AppVersion, string SchemaVersion, string[] Migrations,
    bool Thumbnails, bool Encrypted, BackupTable[] Tables);

/// <summary>One record as the manifest lists it.</summary>
/// <param name="Kind">"table", "file" or "key".</param>
/// <param name="Sha256">Hex.</param>
public sealed record BackupItem(string Kind, string Name, long Bytes, string Sha256);

/// <summary>A sequence's position, so new rows of the restored site don't reuse ids.</summary>
public sealed record BackupSequence(string Name, long? LastValue);

/// <summary>The last record: the preamble again, and every record's size and SHA-256.</summary>
/// <param name="MissingFiles">Uploads the database lists but the disk did not have.</param>
public sealed record BackupManifest(
    int Format, DateTimeOffset CreatedAt, string SiteName, string AppVersion, string SchemaVersion, string[] Migrations,
    bool Thumbnails, bool Encrypted, string PreambleSha256, BackupItem[] Items, BackupSequence[] Sequences, string[] MissingFiles);

/// <summary>The migrations a restore applies around the data: up to the backup's schema, then the rest.</summary>
public sealed record SchemaPlan(IReadOnlyList<string> Before, IReadOnlyList<string> After);

public static partial class BackupRules
{
    /// <summary>
    /// The backup's migrations must be the start of the app's: then the schema is built up to them, the
    /// data loaded, and the newer migrations applied. A backup from a newer app (a migration this one
    /// does not know) is refused, as is one whose history does not match.
    /// </summary>
    public static SchemaPlan Plan(IReadOnlyList<string> backup, IReadOnlyList<string> app)
    {
        if (backup.Count == 0) throw new BackupException("backup.schema_unknown");
        var known = app.ToHashSet(StringComparer.Ordinal);
        var unknown = backup.Where(v => !known.Contains(v)).ToList();
        if (unknown.Count > 0)
        {
            var newest = app.Count == 0 ? "" : app.Max(StringComparer.Ordinal)!;
            throw new BackupException(unknown.Any(v => string.CompareOrdinal(v, newest) > 0)
                ? $"backup.schema_newer|{backup[^1]}|{newest}"
                : "backup.schema_unknown");
        }
        if (backup.Count > app.Count) throw new BackupException("backup.schema_unknown");
        for (var i = 0; i < backup.Count; i++)
            if (!string.Equals(backup[i], app[i], StringComparison.Ordinal)) throw new BackupException("backup.schema_unknown");
        return new SchemaPlan([.. app.Take(backup.Count)], [.. app.Skip(backup.Count)]);
    }

    /// <summary>
    /// Every record read must be in the manifest with the same size and hash, and every one the manifest
    /// lists must have been read. Throws <c>backup.corrupt</c> otherwise.
    /// </summary>
    public static void Verify(BackupManifest manifest, BackupPreamble preamble, RecordDigest preambleDigest, IReadOnlyCollection<BackupItem> seen)
    {
        if (manifest.Format != preamble.Format || manifest.SchemaVersion != preamble.SchemaVersion
            || !manifest.Migrations.SequenceEqual(preamble.Migrations) || manifest.Encrypted != preamble.Encrypted
            || manifest.Thumbnails != preamble.Thumbnails
            || !string.Equals(manifest.PreambleSha256, preambleDigest.Sha256, StringComparison.OrdinalIgnoreCase))
            throw new BackupException("backup.corrupt");
        var listed = new Dictionary<(string, string), BackupItem>();
        foreach (var item in manifest.Items)
            if (!listed.TryAdd((item.Kind, item.Name), item)) throw new BackupException("backup.corrupt");
        if (listed.Count != seen.Count) throw new BackupException("backup.corrupt");
        foreach (var s in seen)
        {
            if (!listed.TryGetValue((s.Kind, s.Name), out var m) || m.Bytes != s.Bytes
                || !string.Equals(m.Sha256, s.Sha256, StringComparison.OrdinalIgnoreCase))
                throw new BackupException("backup.corrupt");
        }
    }

    /// <summary>"files/{32 hex}": an upload, by its id.</summary>
    public static bool IsFileName(string name, out Guid id)
    {
        id = default;
        return name.StartsWith("files/", StringComparison.Ordinal) && name.Length == 6 + 32
            && HexId().IsMatch(name.AsSpan(6)) && Guid.TryParseExact(name[6..], "N", out id);
    }

    /// <summary>"site-icon/{version}/{file}": a file of the site icon in use.</summary>
    public static bool IsSiteIconName(string name, out string version, out string file)
    {
        version = file = "";
        var parts = name.Split('/');
        if (parts is not ["site-icon", var v, var f] || !Settings.SiteIconStore.IsVersion(v) || !Settings.SiteIconImages.Names.Contains(f)) return false;
        (version, file) = (v, f);
        return true;
    }

    public const string KeyName = "secret.key";

    [GeneratedRegex("^[0-9a-f]{32}$")]
    private static partial Regex HexId();
}
