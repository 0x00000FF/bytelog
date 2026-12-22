using System.Text.Json.Nodes;
using Bytelog.Api.Extensions;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Editor;

/// <summary>
/// The editor feature policy in site_settings (<see cref="Key"/>), kept in memory for a few seconds:
/// every document stored is checked against it. Saving replaces the cached copy at once.
/// </summary>
public sealed class EditorFeatureStore(NpgsqlDataSource db, TimeProvider clock, ExtensionStore extensions)
{
    public const string Key = "editor.features";
    private static readonly TimeSpan Ttl = TimeSpan.FromSeconds(10);

    private EditorPolicy? _stored;
    private DateTimeOffset _loadedAt;

    /// <summary>The policy as stored (defaults where nothing is).</summary>
    public async Task<EditorPolicy> StoredAsync()
    {
        if (_stored is { } cached && clock.GetUtcNow() - _loadedAt < Ttl) return cached;
        await using var conn = await db.OpenConnectionAsync();
        var json = await conn.ExecuteScalarAsync<string?>("SELECT value::text FROM site_settings WHERE key = @Key", new { Key });
        EditorPolicy value;
        try
        {
            value = EditorPolicy.Read(json is null ? null : JsonNode.Parse(json));
        }
        catch (System.Text.Json.JsonException)
        {
            value = EditorPolicy.Default;
        }
        (_stored, _loadedAt) = (value, clock.GetUtcNow());
        return value;
    }

    /// <summary>
    /// The policy documents are held to: what is stored, with the settings of plugins that are no longer
    /// installed left out (a plugin installed again starts from the default).
    /// </summary>
    public async Task<EditorPolicy> GetAsync() => (await StoredAsync()).OnlyPlugins(await InstalledPluginIdsAsync());

    public async Task<IReadOnlyList<string>> InstalledPluginIdsAsync() =>
        (await extensions.ListAsync()).Where(e => e.Kind == ExtensionKinds.Plugin).Select(e => e.Id).ToList();

    public async Task SaveAsync(EditorPolicy policy)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO site_settings (key, value) VALUES (@Key, @json::jsonb)
            ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
            """, new { Key, json = policy.ToJson().ToJsonString() });
        (_stored, _loadedAt) = (policy, clock.GetUtcNow());
    }

    /// <summary>A plugin removed takes its settings with it.</summary>
    public async Task ForgetPluginAsync(string pluginId)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            UPDATE site_settings SET value = value #- @path::text[], updated_at = now()
            WHERE key = @Key AND value #> @path::text[] IS NOT NULL
            """, new { Key, path = new[] { "plugins", pluginId } });
        Invalidate();
    }

    public void Invalidate() => _stored = null;
}
