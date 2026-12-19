using System.Security.Cryptography;
using System.Text.Json;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Settings;

/// <summary>One served icon file.</summary>
public sealed record SiteIconFile(byte[] Data, string ContentType, string ETag);

/// <summary>
/// The site icon: files on disk under <c>{SiteIcon:Path}/{version}/</c> (default
/// <c>storage/site-icon</c>), the current version in site_settings ("icon"). Without one the
/// built-in icon is served: files embedded from Settings/DefaultIcon (the feather mark, drawn by
/// SiteIconTests.DefaultIcon).
/// </summary>
public sealed class SiteIconStore
{
    private const string Key = "icon";
    private const string DefaultResourcePrefix = "Bytelog.Api.Settings.DefaultIcon.";
    private static readonly TimeSpan Ttl = TimeSpan.FromSeconds(30);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private sealed record Stored(string Version);
    private sealed record Loaded(string? Version, IReadOnlyDictionary<string, SiteIconFile> Files);

    private readonly NpgsqlDataSource _db;
    private readonly TimeProvider _clock;
    private readonly ILogger<SiteIconStore> _log;
    private readonly string _root;
    private readonly SemaphoreSlim _write = new(1, 1);
    private readonly Lazy<Loaded> _defaults = new(LoadDefaults);

    private string? _version;
    private DateTimeOffset _versionAt = DateTimeOffset.MinValue;
    private Loaded? _current;

    public SiteIconStore(NpgsqlDataSource db, TimeProvider clock, IConfiguration config, IWebHostEnvironment env, ILogger<SiteIconStore> log)
    {
        (_db, _clock, _log) = (db, clock, log);
        _root = RootOf(config, env);
    }

    /// <summary>The folder the icon versions live in (SiteIcon:Path, under the content root when relative).</summary>
    internal static string RootOf(IConfiguration config, IHostEnvironment env) =>
        Path.GetFullPath(Path.Combine(env.ContentRootPath, config["SiteIcon:Path"] ?? "storage/site-icon"));

    /// <summary>The custom icon's version; null when the built-in one is in use.</summary>
    public async Task<string?> GetVersionAsync()
    {
        if (_clock.GetUtcNow() - _versionAt < Ttl) return _version;
        await using var conn = await _db.OpenConnectionAsync();
        var json = await conn.ExecuteScalarAsync<string?>("SELECT value::text FROM site_settings WHERE key = @Key", new { Key });
        var version = json is null ? null : JsonSerializer.Deserialize<Stored>(json, Json)?.Version;
        (_version, _versionAt) = (IsVersion(version) ? version : null, _clock.GetUtcNow());
        return _version;
    }

    /// <summary>A file of the icon in use, or null for a name that is not one of <see cref="SiteIconImages.Names"/>.</summary>
    public async Task<(SiteIconFile File, string? Version)?> GetFileAsync(string name)
    {
        if (!SiteIconImages.Names.Contains(name)) return null;
        var loaded = await CurrentAsync();
        return (loaded.Files[name], loaded.Version);
    }

    public async Task<string> SaveAsync(SiteIconSet set, CancellationToken ct)
    {
        await _write.WaitAsync(ct);
        try
        {
            var previous = await GetVersionAsync();
            var dir = Path.Combine(_root, set.Version);
            if (!Directory.Exists(dir))
            {
                Directory.CreateDirectory(_root);
                var temp = Path.Combine(_root, ".tmp-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(temp);
                try
                {
                    foreach (var (name, data) in set.Files) await File.WriteAllBytesAsync(Path.Combine(temp, name), data, ct);
                    Directory.Move(temp, dir);
                }
                catch
                {
                    if (Directory.Exists(temp)) Directory.Delete(temp, recursive: true);
                    if (!Directory.Exists(dir)) throw;
                }
            }

            await using (var conn = await _db.OpenConnectionAsync(ct))
                await conn.ExecuteAsync("""
                    INSERT INTO site_settings (key, value) VALUES (@Key, @json::jsonb)
                    ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
                    """, new { Key, json = JsonSerializer.Serialize(new Stored(set.Version), Json) });
            (_version, _versionAt, _current) = (set.Version, _clock.GetUtcNow(), ToLoaded(set.Version, set.Files));
            if (previous != set.Version) RemoveVersion(previous);
            return set.Version;
        }
        finally
        {
            _write.Release();
        }
    }

    /// <summary>Back to the built-in icon.</summary>
    public async Task ResetAsync(CancellationToken ct)
    {
        await _write.WaitAsync(ct);
        try
        {
            var previous = await GetVersionAsync();
            await using (var conn = await _db.OpenConnectionAsync(ct))
                await conn.ExecuteAsync("DELETE FROM site_settings WHERE key = @Key", new { Key });
            (_version, _versionAt, _current) = (null, _clock.GetUtcNow(), null);
            RemoveVersion(previous);
        }
        finally
        {
            _write.Release();
        }
    }

    private async Task<Loaded> CurrentAsync()
    {
        var version = await GetVersionAsync();
        if (version is null) return _defaults.Value;
        if (_current is { } c && c.Version == version) return c;

        var dir = Path.Combine(_root, version);
        var files = new Dictionary<string, byte[]>();
        foreach (var name in SiteIconImages.Names)
        {
            var path = Path.Combine(dir, name);
            if (!File.Exists(path))
            {
                _log.LogWarning("Site icon {Version} is missing {Name}; serving the built-in icon.", version, name);
                return _defaults.Value;
            }
            files[name] = await File.ReadAllBytesAsync(path);
        }
        var loaded = ToLoaded(version, files);
        _current = loaded;
        return loaded;
    }

    /// <summary>Only the one directory this site used, so other sites sharing the folder keep theirs.</summary>
    private void RemoveVersion(string? version)
    {
        if (!IsVersion(version)) return;
        try
        {
            var dir = Path.Combine(_root, version!);
            if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
        }
        catch (IOException e)
        {
            _log.LogWarning(e, "Could not remove the old site icon {Version}.", version);
        }
    }

    internal static bool IsVersion(string? v) => v is { Length: 16 } && v.All(char.IsAsciiHexDigitLower);

    private static Loaded ToLoaded(string? version, IReadOnlyDictionary<string, byte[]> files) => new(version,
        files.ToDictionary(f => f.Key, f => new SiteIconFile(f.Value, SiteIconImages.ContentType(f.Key),
            "\"" + Convert.ToHexStringLower(SHA256.HashData(f.Value))[..32] + "\"")));

    /// <summary>Embedded file of the built-in icon for each public name.</summary>
    internal static readonly IReadOnlyDictionary<string, string> DefaultFiles = new Dictionary<string, string>
    {
        ["icon-32.png"] = "default-icon-32.png",
        ["icon-192.png"] = "default-icon-192.png",
        ["icon-512.png"] = "default-icon-512.png",
        [SiteIconImages.AppleTouch] = "apple-touch-icon.png",
        [SiteIconImages.Favicon] = "favicon.ico",
    };

    private static Loaded LoadDefaults() =>
        ToLoaded(null, SiteIconImages.Names.ToDictionary(n => n, DefaultFile));

    /// <summary>A file of the built-in icon, by public name.</summary>
    internal static byte[] DefaultFile(string name)
    {
        var resource = DefaultResourcePrefix + DefaultFiles[name];
        using var stream = typeof(SiteIconStore).Assembly.GetManifestResourceStream(resource)
            ?? throw new InvalidOperationException($"Missing embedded resource {resource}.");
        using var ms = new MemoryStream();
        stream.CopyTo(ms);
        return ms.ToArray();
    }
}
