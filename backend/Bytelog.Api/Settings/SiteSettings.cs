using System.Text.Json;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Settings;

/// <summary>Who may comment. Providers are keys from <see cref="Auth.ExternalProviders"/>.</summary>
public sealed record CommentSettings(string[] Providers, bool AllowGuests, bool AllowMembers)
{
    public static readonly CommentSettings Default = new([], AllowGuests: false, AllowMembers: true);
}

/// <summary>Admin-editable settings in site_settings, cached in memory for a short time.</summary>
public sealed class SiteSettingsService(NpgsqlDataSource db, TimeProvider clock)
{
    private const string CommentsKey = "comments";
    private static readonly TimeSpan Ttl = TimeSpan.FromSeconds(30);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private CommentSettings? _comments;
    private DateTimeOffset _loadedAt;

    public async Task<CommentSettings> GetCommentsAsync()
    {
        if (_comments is { } cached && clock.GetUtcNow() - _loadedAt < Ttl) return cached;
        await using var conn = await db.OpenConnectionAsync();
        var json = await conn.ExecuteScalarAsync<string?>("SELECT value::text FROM site_settings WHERE key = @CommentsKey", new { CommentsKey });
        var value = json is null ? CommentSettings.Default : JsonSerializer.Deserialize<CommentSettings>(json, Json) ?? CommentSettings.Default;
        (_comments, _loadedAt) = (value, clock.GetUtcNow());
        return value;
    }

    public async Task SetCommentsAsync(CommentSettings value)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO site_settings (key, value) VALUES (@CommentsKey, @json::jsonb)
            ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
            """, new { CommentsKey, json = JsonSerializer.Serialize(value, Json) });
        (_comments, _loadedAt) = (value, clock.GetUtcNow());
    }
}
