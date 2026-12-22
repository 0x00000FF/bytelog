using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dapper;
using Json.Schema;
using Npgsql;

namespace Bytelog.Api.Extensions;

/// <summary>A stored file's description (its bytes are read only when served).</summary>
public sealed record ExtensionFileInfo(string Path, long Size, string Sha256, string Integrity, string ContentType);

/// <summary>A stored file, to serve.</summary>
public sealed record ExtensionFileContent(byte[] Content, string Sha256, string ContentType);

/// <summary>An installed theme or plugin.</summary>
/// <param name="Settings">A theme's settings as stored (check them with <see cref="ThemeSettings.Prune"/> before use).</param>
public sealed record InstalledExtension(string Kind, string Id, string Version, string Name, ExtensionManifest Manifest, bool Builtin,
    bool Enabled, JsonObject Settings, SignatureResult? Signature, DateTimeOffset InstalledAt, DateTimeOffset UpdatedAt,
    IReadOnlyDictionary<string, ExtensionFileInfo> Files);

public sealed record TrustedKey(string Fingerprint, IReadOnlyList<string> UserIds, string Armored, DateTimeOffset AddedAt);

public enum ExtensionUpdate { Ok, NotFound }

/// <summary>
/// extensions, extension_files and trusted_keys. The list of what is installed (without file bytes)
/// is kept in memory for a few seconds: every page asks for the theme and the plugins.
/// </summary>
public sealed class ExtensionStore(NpgsqlDataSource db, TimeProvider clock, IConfiguration config)
{
    public const string SafeModeKey = "extensions.safeMode";
    private static readonly TimeSpan Ttl = TimeSpan.FromSeconds(10);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private IReadOnlyList<InstalledExtension>? _all;
    private DateTimeOffset _loadedAt;
    private bool? _safeMode;
    private DateTimeOffset _safeModeAt;
    /// <summary>Block schemas by plugin, version and file: a version's files never change.</summary>
    private readonly ConcurrentDictionary<string, JsonSchema?> _schemas = new(StringComparer.Ordinal);

    private sealed record Row(string Kind, string Id, string Version, string Name, string Manifest, bool Builtin, bool Enabled,
        string Settings, string? Signature, DateTime InstalledAt, DateTime UpdatedAt);

    private sealed record FileRow(string Kind, string Id, string Path, long Size, string Sha256, string Integrity, string ContentType);

    // ---- safe mode ------------------------------------------------------------------------------

    /// <summary>Extensions:SafeMode in configuration: safe mode on, and the admin cannot switch it off.</summary>
    public bool SafeModeForced => config.GetValue("Extensions:SafeMode", false);

    /// <summary>Safe mode as it applies: forced by configuration, or switched on by the admin.</summary>
    public async Task<bool> SafeModeAsync() => SafeModeForced || await StoredSafeModeAsync();

    private async Task<bool> StoredSafeModeAsync()
    {
        if (_safeMode is { } cached && clock.GetUtcNow() - _safeModeAt < Ttl) return cached;
        await using var conn = await db.OpenConnectionAsync();
        var json = await conn.ExecuteScalarAsync<string?>("SELECT value::text FROM site_settings WHERE key = @SafeModeKey", new { SafeModeKey });
        var value = json is not null && JsonNode.Parse(json) is JsonValue v && v.TryGetValue<bool>(out var b) && b;
        (_safeMode, _safeModeAt) = (value, clock.GetUtcNow());
        return value;
    }

    public async Task SetSafeModeAsync(bool enabled)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO site_settings (key, value) VALUES (@SafeModeKey, @json::jsonb)
            ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
            """, new { SafeModeKey, json = enabled ? "true" : "false" });
        (_safeMode, _safeModeAt) = (enabled, clock.GetUtcNow());
    }

    // ---- installed ------------------------------------------------------------------------------

    public async Task<IReadOnlyList<InstalledExtension>> ListAsync()
    {
        if (_all is { } cached && clock.GetUtcNow() - _loadedAt < Ttl) return cached;
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<Row>("""
            SELECT kind, id, version, name, manifest::text AS manifest, builtin, enabled, settings::text AS settings,
                   signature::text AS signature, installed_at AS installedat, updated_at AS updatedat
            FROM extensions
            """);
        var files = (await conn.QueryAsync<FileRow>("""
            SELECT kind, id, path, octet_length(content)::bigint AS size, sha256, integrity, content_type AS contenttype
            FROM extension_files
            """)).ToLookup(f => (f.Kind, f.Id));
        var list = new List<InstalledExtension>();
        foreach (var r in rows)
        {
            if (ToInstalled(r, files[(r.Kind, r.Id)]) is { } e) list.Add(e);
        }
        list.Sort((a, b) => string.CompareOrdinal(a.Kind + "/" + a.Id, b.Kind + "/" + b.Id));
        (_all, _loadedAt) = (list, clock.GetUtcNow());
        return list;
    }

    public async Task<InstalledExtension?> GetAsync(string kind, string id) =>
        (await ListAsync()).FirstOrDefault(e => e.Kind == kind && e.Id == id);

    public void Invalidate() => _all = null;

    private static InstalledExtension? ToInstalled(Row r, IEnumerable<FileRow> files)
    {
        ExtensionManifest manifest;
        if (r.Builtin && r.Kind == ExtensionKinds.Theme && r.Id == ThemeDefaults.Id) manifest = ThemeDefaults.Manifest;
        else if (!ExtensionManifestReader.TryRead(JsonNode.Parse(r.Manifest), out manifest, out _, stored: true)) return null;
        var settings = JsonNode.Parse(r.Settings) as JsonObject ?? [];
        var signature = r.Signature is null ? null : JsonSerializer.Deserialize<SignatureResult>(r.Signature, Json);
        return new InstalledExtension(r.Kind, r.Id, r.Version, r.Name, manifest, r.Builtin, r.Enabled, settings, signature,
            Utc(r.InstalledAt), Utc(r.UpdatedAt),
            files.ToDictionary(f => f.Path, f => new ExtensionFileInfo(f.Path, f.Size, f.Sha256, f.Integrity, f.ContentType), StringComparer.Ordinal));
    }

    private static DateTimeOffset Utc(DateTime t) => new(DateTime.SpecifyKind(t, DateTimeKind.Utc));

    /// <summary>A file of the installed version; null when that version or file is not installed.</summary>
    public async Task<ExtensionFileContent?> GetFileAsync(string kind, string id, string version, string path)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<ExtensionFileContent>("""
            SELECT f.content, f.sha256, f.content_type AS contenttype
            FROM extension_files f JOIN extensions e ON e.kind = f.kind AND e.id = f.id
            WHERE f.kind = @kind AND f.id = @id AND e.version = @version AND f.path = @path
            """, new { kind, id, version, path });
    }

    /// <summary>
    /// Installs a package, or replaces the installed one with the same kind and id: its files are
    /// replaced; it stays switched on or off, and keeps the settings that still apply. A new one is off.
    /// </summary>
    public async Task<InstalledExtension> InstallAsync(ExtensionPackage package, SignatureResult signature, ParsedKey? trust)
    {
        var m = package.Manifest;
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var existingSettings = await conn.ExecuteScalarAsync<string?>(
            "SELECT settings::text FROM extensions WHERE kind = @Kind AND id = @Id FOR UPDATE", new { m.Kind, m.Id }, tx);
        var settings = m.IsTheme
            ? ThemeSettings.Prune(existingSettings is null ? null : JsonNode.Parse(existingSettings) as JsonObject, m)
            : new JsonObject();
        await conn.ExecuteAsync("""
            INSERT INTO extensions (kind, id, version, name, manifest, builtin, enabled, settings, signature)
            VALUES (@Kind, @Id, @Version, @Name, @manifest::jsonb, false, false, @settings::jsonb, @signature::jsonb)
            ON CONFLICT (kind, id) DO UPDATE SET
                version = excluded.version, name = excluded.name, manifest = excluded.manifest,
                settings = excluded.settings, signature = excluded.signature, updated_at = now()
            """, new
        {
            m.Kind, m.Id, m.Version, m.Name,
            manifest = m.ToJson().ToJsonString(),
            settings = settings.ToJsonString(),
            signature = JsonSerializer.Serialize(signature, Json),
        }, tx);
        await conn.ExecuteAsync("DELETE FROM extension_files WHERE kind = @Kind AND id = @Id", new { m.Kind, m.Id }, tx);
        foreach (var f in package.Files)
        {
            await conn.ExecuteAsync("""
                INSERT INTO extension_files (kind, id, path, content, sha256, integrity, content_type)
                VALUES (@Kind, @Id, @Path, @Content, @Sha256, @Integrity, @ContentType)
                """, new { m.Kind, m.Id, f.Path, f.Content, f.Sha256, f.Integrity, f.ContentType }, tx);
        }
        if (trust is not null) await AddTrustedKeyAsync(conn, tx, trust);
        await tx.CommitAsync();
        Invalidate();
        return (await GetAsync(m.Kind, m.Id))!;
    }

    /// <summary>
    /// Switches an extension on or off and saves a theme's settings (null keeps either). A theme
    /// switched on becomes the one in use, and the others go off.
    /// </summary>
    public async Task<ExtensionUpdate> UpdateAsync(string kind, string id, bool? enabled, JsonObject? settings)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var found = await conn.ExecuteScalarAsync<int?>(
            "SELECT 1 FROM extensions WHERE kind = @kind AND id = @id FOR UPDATE", new { kind, id }, tx);
        if (found is null) return ExtensionUpdate.NotFound;
        if (kind == ExtensionKinds.Theme && enabled == true)
        {
            // Two statements: the one-theme index is checked row by row.
            await conn.ExecuteAsync("UPDATE extensions SET enabled = false, updated_at = now() WHERE kind = 'theme' AND enabled AND id <> @id",
                new { id }, tx);
        }
        await conn.ExecuteAsync("""
            UPDATE extensions SET
                enabled = COALESCE(@enabled, enabled),
                settings = COALESCE(@settings::jsonb, settings),
                updated_at = now()
            WHERE kind = @kind AND id = @id
            """, new { kind, id, enabled, settings = settings?.ToJsonString() }, tx);
        await tx.CommitAsync();
        Invalidate();
        return ExtensionUpdate.Ok;
    }

    public async Task<bool> DeleteAsync(string kind, string id)
    {
        await using var conn = await db.OpenConnectionAsync();
        var n = await conn.ExecuteAsync("DELETE FROM extensions WHERE kind = @kind AND id = @id AND NOT builtin", new { kind, id });
        Invalidate();
        return n > 0;
    }

    /// <summary>A plugin block's schema (compiled once per installed version); null when the file is missing or not a schema.</summary>
    public async Task<JsonSchema?> SchemaAsync(InstalledExtension plugin, string path)
    {
        var key = $"{plugin.Id}\n{plugin.Version}\n{plugin.Files.GetValueOrDefault(path)?.Sha256}\n{path}";
        if (_schemas.TryGetValue(key, out var cached)) return cached;
        var file = await GetFileAsync(plugin.Kind, plugin.Id, plugin.Version, path);
        var schema = file is null ? null : ExtensionSchema.TryCompile(file.Content);
        if (_schemas.Count > 500) _schemas.Clear();
        _schemas[key] = schema;
        return schema;
    }

    // ---- trusted keys ---------------------------------------------------------------------------

    private sealed class KeyRow
    {
        public string Fingerprint { get; set; } = "";
        public string[] UserIds { get; set; } = [];
        public string Armored { get; set; } = "";
        public DateTime AddedAt { get; set; }
    }

    public async Task<IReadOnlyList<TrustedKey>> TrustedKeysAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<KeyRow>(
            "SELECT fingerprint, user_ids AS userids, armored, added_at AS addedat FROM trusted_keys ORDER BY added_at, fingerprint");
        return rows.Select(r => new TrustedKey(r.Fingerprint, r.UserIds, r.Armored, Utc(r.AddedAt))).ToList();
    }

    public async Task<TrustedKey> AddTrustedKeyAsync(ParsedKey key)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await AddTrustedKeyAsync(conn, tx, key);
        await tx.CommitAsync();
        return (await TrustedKeysAsync()).First(k => k.Fingerprint == key.Fingerprint);
    }

    private static Task AddTrustedKeyAsync(NpgsqlConnection conn, NpgsqlTransaction tx, ParsedKey key) =>
        conn.ExecuteAsync("""
            INSERT INTO trusted_keys (fingerprint, user_ids, armored) VALUES (@Fingerprint, @userIds, @Armored)
            ON CONFLICT (fingerprint) DO UPDATE SET user_ids = excluded.user_ids, armored = excluded.armored
            """, new { key.Fingerprint, userIds = key.UserIds.ToArray(), key.Armored }, tx);

    public async Task<bool> DeleteTrustedKeyAsync(string fingerprint)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteAsync("DELETE FROM trusted_keys WHERE fingerprint = @fingerprint", new { fingerprint }) > 0;
    }
}
