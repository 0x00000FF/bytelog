using System.Security.Cryptography;
using System.Text;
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
/// <param name="ManifestSha256">The SHA-256 of the manifest.json it was installed from; null when not kept.</param>
public sealed record InstalledExtension(string Kind, string Id, string Version, string Name, ExtensionManifest Manifest, bool Builtin,
    bool Enabled, JsonObject Settings, SignatureResult? Signature, DateTimeOffset InstalledAt, DateTimeOffset UpdatedAt,
    IReadOnlyDictionary<string, ExtensionFileInfo> Files, string? ManifestSha256 = null);

public sealed record TrustedKey(string Fingerprint, IReadOnlyList<string> UserIds, string Armored, DateTimeOffset AddedAt);

public enum ExtensionUpdate { Ok, NotFound }

public enum InstallStatus
{
    Installed,
    /// <summary>The same package was installed already: nothing changed.</summary>
    Unchanged,
    /// <summary>Another package of the version installed: refused.</summary>
    SameVersion,
}

/// <param name="Disabled">The installed one was on and the new version is off (<see cref="ExtensionRules.Disables"/>).</param>
public sealed record InstallOutcome(InstallStatus Status, InstalledExtension? Extension, bool Disabled = false);

/// <summary>Safe mode as it applies, and a value that changes whenever anything that shapes the site's pages does.</summary>
public sealed record ExtensionState(bool SafeMode, string Generation);

/// <summary>
/// extensions, extension_files and trusted_keys. What is installed (without file bytes), safe mode
/// and the generation are kept in memory: every page asks for them. The generation is read again from
/// the database at most every <see cref="StateTtl"/> (other instances' changes), and at once after a
/// change made here; the list is read again whenever the generation moves.
/// </summary>
public sealed class ExtensionStore(NpgsqlDataSource db, TimeProvider clock, IConfiguration config)
{
    public const string SafeModeKey = "extensions.safeMode";
    public static readonly TimeSpan StateTtl = TimeSpan.FromSeconds(2);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private readonly object _gate = new();
    private (bool SafeMode, string Fingerprint, DateTimeOffset At)? _state;
    private (IReadOnlyList<InstalledExtension> List, string Fingerprint)? _all;
    private (IReadOnlySet<string> Set, string Fingerprint)? _trusted;

    /// <summary>Block schemas by plugin, version and file: a version's files never change.</summary>
    private readonly Lru<string, JsonSchema?> _schemas = new(500);
    /// <summary>Whether a block's data fits its schema, by plugin version, block and data hash (<see cref="DataVerdictKey"/>).</summary>
    private readonly Lru<string, bool> _verdicts = new(2048);

    private sealed record Row(string Kind, string Id, string Version, string Name, string Manifest, bool Builtin, bool Enabled,
        string Settings, string? Signature, DateTime InstalledAt, DateTime UpdatedAt, string? ManifestSha256);

    private sealed class StateRow
    {
        public string Extensions { get; set; } = "";
        public string Keys { get; set; } = "";
        public string? Safe { get; set; }
        public string? SafeAt { get; set; }
    }

    private sealed record FileRow(string Kind, string Id, string Path, long Size, string Sha256, string Integrity, string ContentType);

    // ---- state: safe mode and generation --------------------------------------------------------

    /// <summary>Extensions:SafeMode in configuration: safe mode on, and the admin cannot switch it off.</summary>
    public bool SafeModeForced => config.GetValue("Extensions:SafeMode", false);

    /// <summary>Safe mode as it applies: forced by configuration, or switched on by the admin.</summary>
    public async Task<bool> SafeModeAsync() => (await StateAsync()).SafeMode;

    /// <summary>Safe mode and the generation, from memory (read again at most every <see cref="StateTtl"/>).</summary>
    public async Task<ExtensionState> StateAsync()
    {
        var (stored, fingerprint) = await StoredStateAsync();
        var forced = SafeModeForced;
        return new ExtensionState(forced || stored, Generation(fingerprint, forced));
    }

    public static string Generation(string fingerprint, bool forced) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"{fingerprint}\n{(forced ? 1 : 0)}")))[..20];

    private async Task<(bool SafeMode, string Fingerprint)> StoredStateAsync()
    {
        lock (_gate)
        {
            if (_state is { } s && clock.GetUtcNow() - s.At < StateTtl) return (s.SafeMode, s.Fingerprint);
        }
        await using var conn = await db.OpenConnectionAsync();
        // What is installed and how (updated_at moves on every change, count on removal), the trusted
        // keys, and the safe mode setting.
        var row = await conn.QuerySingleAsync<StateRow>("""
            SELECT (SELECT coalesce(max(updated_at)::text, '') || '/' || count(*) FROM extensions) AS extensions,
                   (SELECT coalesce(max(added_at)::text, '') || '/' || count(*) || '/'
                           || coalesce(string_agg(fingerprint, ',' ORDER BY fingerprint), '') FROM trusted_keys) AS keys,
                   (SELECT value::text FROM site_settings WHERE key = @SafeModeKey) AS safe,
                   (SELECT updated_at::text FROM site_settings WHERE key = @SafeModeKey) AS safeat
            """, new { SafeModeKey });
        var safe = row.Safe is not null && JsonNode.Parse(row.Safe) is JsonValue v && v.TryGetValue<bool>(out var b) && b;
        var fingerprint = $"{row.Extensions}\n{row.Keys}\n{row.Safe}/{row.SafeAt}";
        lock (_gate)
        {
            _state = (safe, fingerprint, clock.GetUtcNow());
        }
        return (safe, fingerprint);
    }

    /// <summary>Forgets what is kept in memory: the next read goes to the database.</summary>
    public void Invalidate()
    {
        lock (_gate)
        {
            _state = null;
            _all = null;
            _trusted = null;
        }
    }

    public async Task SetSafeModeAsync(bool enabled)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO site_settings (key, value) VALUES (@SafeModeKey, @json::jsonb)
            ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
            """, new { SafeModeKey, json = enabled ? "true" : "false" });
        Invalidate();
    }

    // ---- installed ------------------------------------------------------------------------------

    public async Task<IReadOnlyList<InstalledExtension>> ListAsync()
    {
        var (_, fingerprint) = await StoredStateAsync();
        lock (_gate)
        {
            if (_all is { } cached && cached.Fingerprint == fingerprint) return cached.List;
        }
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<Row>(RowSelect);
        var files = (await conn.QueryAsync<FileRow>(FileSelect)).ToLookup(f => (f.Kind, f.Id));
        var list = new List<InstalledExtension>();
        foreach (var r in rows)
        {
            if (ToInstalled(r, files[(r.Kind, r.Id)]) is { } e) list.Add(e);
        }
        list.Sort((a, b) => string.CompareOrdinal(a.Kind + "/" + a.Id, b.Kind + "/" + b.Id));
        lock (_gate)
        {
            _all = (list, fingerprint);
        }
        return list;
    }

    private const string RowSelect = """
        SELECT kind, id, version, name, manifest::text AS manifest, builtin, enabled, settings::text AS settings,
               signature::text AS signature, installed_at AS installedat, updated_at AS updatedat, manifest_sha256 AS manifestsha256
        FROM extensions
        """;

    private const string FileSelect = """
        SELECT kind, id, path, octet_length(content)::bigint AS size, sha256, integrity, content_type AS contenttype
        FROM extension_files
        """;

    public async Task<InstalledExtension?> GetAsync(string kind, string id) =>
        (await ListAsync()).FirstOrDefault(e => e.Kind == kind && e.Id == id);

    private static InstalledExtension? ToInstalled(Row r, IEnumerable<FileRow> files)
    {
        ExtensionManifest manifest;
        if (r.Builtin && r.Kind == ExtensionKinds.Theme && r.Id == ThemeDefaults.Id) manifest = ThemeDefaults.Manifest;
        else if (!ExtensionManifestReader.TryRead(JsonNode.Parse(r.Manifest), out manifest, out _, stored: true)) return null;
        var settings = JsonNode.Parse(r.Settings) as JsonObject ?? [];
        var signature = r.Signature is null ? null : JsonSerializer.Deserialize<SignatureResult>(r.Signature, Json);
        return new InstalledExtension(r.Kind, r.Id, r.Version, r.Name, manifest, r.Builtin, r.Enabled, settings, signature,
            Utc(r.InstalledAt), Utc(r.UpdatedAt),
            files.ToDictionary(f => f.Path, f => new ExtensionFileInfo(f.Path, f.Size, f.Sha256, f.Integrity, f.ContentType), StringComparer.Ordinal),
            r.ManifestSha256);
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

    public static string ManifestSha256(ExtensionPackage package) => Convert.ToHexStringLower(SHA256.HashData(package.ManifestBytes));

    /// <summary>The SHA-256 of a package's main module (a plugin's), or null.</summary>
    public static string? MainSha256(ExtensionManifest m, Func<string, string?> sha) => m.Main is { } main ? sha(main) : null;

    /// <summary>
    /// Installs a package, or replaces the installed one with the same kind and id: its files are
    /// replaced, it keeps the settings that still apply, and it stays switched on unless
    /// <see cref="ExtensionRules.Disables"/> says otherwise (a theme in use that goes off leaves
    /// ByteDefault in use). A new one is off. The same version installs again only as the same package.
    /// </summary>
    /// <param name="trustedBefore">The trusted keys' fingerprints before this install (the ones its review was shown with).</param>
    public async Task<InstallOutcome> InstallAsync(ExtensionPackage package, SignatureResult signature, ParsedKey? trust,
        IReadOnlySet<string> trustedBefore)
    {
        var m = package.Manifest;
        var sha = ManifestSha256(package);
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var row = await conn.QuerySingleOrDefaultAsync<Row>(RowSelect + " WHERE kind = @Kind AND id = @Id FOR UPDATE", new { m.Kind, m.Id }, tx);
        InstalledExtension? existing = null;
        if (row is not null)
        {
            var files = await conn.QueryAsync<FileRow>(FileSelect + " WHERE kind = @Kind AND id = @Id", new { m.Kind, m.Id }, tx);
            existing = ToInstalled(row, files);
        }
        switch (ExtensionRules.CompareVersion(row?.Version, row?.ManifestSha256, m.Version, sha))
        {
            case SameVersion.Unchanged:
                await tx.RollbackAsync();
                return new InstallOutcome(InstallStatus.Unchanged, await GetFreshAsync(m.Kind, m.Id));
            case SameVersion.Conflict:
                await tx.RollbackAsync();
                return new InstallOutcome(InstallStatus.SameVersion, null);
        }

        var disable = ExtensionRules.Disables(existing, existing is null ? null : MainSha256(existing.Manifest, p => existing.Files.GetValueOrDefault(p)?.Sha256),
            m, ExtensionRules.WithTrust(signature, trustedBefore)!, MainSha256(m, p => package.Files.FirstOrDefault(f => f.Path == p)?.Sha256));
        var settings = m.IsTheme ? ThemeSettings.Prune(existing?.Settings, m) : new JsonObject();
        await conn.ExecuteAsync("""
            INSERT INTO extensions (kind, id, version, name, manifest, builtin, enabled, settings, signature, manifest_sha256)
            VALUES (@Kind, @Id, @Version, @Name, @manifest::jsonb, false, false, @settings::jsonb, @signature::jsonb, @sha)
            ON CONFLICT (kind, id) DO UPDATE SET
                version = excluded.version, name = excluded.name, manifest = excluded.manifest,
                settings = excluded.settings, signature = excluded.signature, manifest_sha256 = excluded.manifest_sha256,
                enabled = extensions.enabled AND NOT @disable, updated_at = now()
            """, new
        {
            m.Kind, m.Id, m.Version, m.Name,
            manifest = m.ToJson().ToJsonString(),
            settings = settings.ToJsonString(),
            signature = JsonSerializer.Serialize(signature, Json),
            sha,
            disable,
        }, tx);
        if (disable && m.IsTheme)
        {
            await conn.ExecuteAsync("UPDATE extensions SET enabled = true, updated_at = now() WHERE kind = 'theme' AND id = @Id",
                new { Id = ThemeDefaults.Id }, tx);
        }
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
        return new InstallOutcome(InstallStatus.Installed, await GetFreshAsync(m.Kind, m.Id), disable);
    }

    private async Task<InstalledExtension?> GetFreshAsync(string kind, string id)
    {
        Invalidate();
        return await GetAsync(kind, id);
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
        if (_schemas.TryGet(key, out var cached)) return cached;
        var file = await GetFileAsync(plugin.Kind, plugin.Id, plugin.Version, path);
        var schema = file is null ? null : ExtensionSchema.TryCompile(file.Content);
        _schemas.Set(key, schema);
        return schema;
    }

    /// <summary>
    /// Whether a block's data (as JSON text) fits its schema: from memory when this data was checked for
    /// this version and block before, else evaluated within <paramref name="budget"/>. Null when the
    /// time ran out (not remembered).
    /// </summary>
    public async Task<bool?> DataFitsAsync(InstalledExtension plugin, PluginBlock block, string data, SchemaBudget budget)
    {
        var key = DataVerdictKey(plugin, block.Name, data);
        if (_verdicts.TryGet(key, out var known)) return known;
        if (block.Schema is not { } path || await SchemaAsync(plugin, path) is not { } schema)
        {
            _verdicts.Set(key, false);
            return false;
        }
        var fits = await ExtensionSchema.IsValidWithinAsync(schema, data, budget);
        if (fits is { } v) _verdicts.Set(key, v);
        return fits;
    }

    public static string DataVerdictKey(InstalledExtension plugin, string block, string data) =>
        $"{plugin.Id}@{plugin.Version}\n{plugin.ManifestSha256}\n{block}\n{Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(data)))}";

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

    /// <summary>The trusted keys' fingerprints as they are now (read again whenever the generation moves).</summary>
    public async Task<IReadOnlySet<string>> TrustedFingerprintsAsync()
    {
        var (_, fingerprint) = await StoredStateAsync();
        lock (_gate)
        {
            if (_trusted is { } t && t.Fingerprint == fingerprint) return t.Set;
        }
        await using var conn = await db.OpenConnectionAsync();
        var set = (await conn.QueryAsync<string>("SELECT fingerprint FROM trusted_keys")).ToHashSet(StringComparer.Ordinal);
        lock (_gate)
        {
            _trusted = (set, fingerprint);
        }
        return set;
    }

    public async Task<TrustedKey> AddTrustedKeyAsync(ParsedKey key)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await AddTrustedKeyAsync(conn, tx, key);
        await tx.CommitAsync();
        Invalidate();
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
        var n = await conn.ExecuteAsync("DELETE FROM trusted_keys WHERE fingerprint = @fingerprint", new { fingerprint });
        Invalidate();
        return n > 0;
    }
}

/// <summary>A small least-recently-used cache, safe across threads.</summary>
public sealed class Lru<TKey, TValue>(int capacity) where TKey : notnull
{
    private readonly Dictionary<TKey, LinkedListNode<(TKey Key, TValue Value)>> _map = new();
    private readonly LinkedList<(TKey Key, TValue Value)> _order = new();

    public int Count
    {
        get { lock (_map) return _map.Count; }
    }

    public bool TryGet(TKey key, out TValue value)
    {
        lock (_map)
        {
            if (_map.TryGetValue(key, out var node))
            {
                _order.Remove(node);
                _order.AddFirst(node);
                value = node.Value.Value;
                return true;
            }
        }
        value = default!;
        return false;
    }

    public void Set(TKey key, TValue value)
    {
        lock (_map)
        {
            if (_map.TryGetValue(key, out var old)) _order.Remove(old);
            var node = new LinkedListNode<(TKey, TValue)>((key, value));
            _order.AddFirst(node);
            _map[key] = node;
            while (_map.Count > capacity)
            {
                var last = _order.Last!;
                _order.RemoveLast();
                _map.Remove(last.Value.Key);
            }
        }
    }
}
