using System.Text.Json;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Settings;

/// <summary>
/// Who may comment, and how people may sign in. <paramref name="Providers"/> (for comments) and
/// <paramref name="SignIn"/> (to sign in to any account an identity is linked to) are keys from
/// <see cref="Auth.ExternalProviders"/>. <paramref name="Guestbook"/>: the guestbook is open (the same
/// people may write in it as may comment).
/// </summary>
public sealed record CommentSettings(string[] Providers, bool AllowGuests, bool AllowMembers, string[]? SignIn = null, bool Guestbook = true)
{
    [System.Text.Json.Serialization.JsonIgnore] public string[] SignInProviders => SignIn ?? [];

    public static readonly CommentSettings Default = new([], AllowGuests: false, AllowMembers: true);
}

/// <summary>The site as the admin set it up. Starts from configuration (Auth, Blog, Visits sections).</summary>
public sealed record SiteConfig(
    string Name, string Description, string? SiteUrl, bool AllowRegistration, string PostPolicy, int VisitRetentionDays,
    bool RequireEmailVerification = false)
{
    public const string AdminsPost = "admins";
    public const string MembersPost = "members";
    public bool OnlyAdminsCanPost => PostPolicy != MembersPost;
}

/// <summary>Admin-editable settings in site_settings, cached in memory for a short time.</summary>
public sealed class SiteSettingsService(
    NpgsqlDataSource db, TimeProvider clock, Microsoft.Extensions.Options.IOptions<Auth.AuthOptions> auth,
    Microsoft.Extensions.Options.IOptions<Entries.BlogOptions> blog, Microsoft.Extensions.Options.IOptions<Admin.VisitOptions> visits)
{
    private const string CommentsKey = "comments";
    private const string SiteKey = "site";
    private static readonly TimeSpan Ttl = TimeSpan.FromSeconds(30);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private CommentSettings? _comments;
    private DateTimeOffset _loadedAt;
    private SiteConfig? _site;
    private DateTimeOffset _siteLoadedAt;

    private SiteConfig SiteDefaults => new("bytelog", "", null, auth.Value.AllowRegistration,
        blog.Value.OnlyAdminsCanPost ? SiteConfig.AdminsPost : SiteConfig.MembersPost, visits.Value.RetentionDays);

    public async Task<SiteConfig> GetSiteAsync()
    {
        if (_site is { } cached && clock.GetUtcNow() - _siteLoadedAt < Ttl) return cached;
        await using var conn = await db.OpenConnectionAsync();
        var json = await conn.ExecuteScalarAsync<string?>("SELECT value::text FROM site_settings WHERE key = @SiteKey", new { SiteKey });
        var value = json is null ? SiteDefaults : JsonSerializer.Deserialize<SiteConfig>(json, Json) ?? SiteDefaults;
        (_site, _siteLoadedAt) = (value, clock.GetUtcNow());
        return value;
    }

    public async Task SetSiteAsync(SiteConfig value)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO site_settings (key, value) VALUES (@SiteKey, @json::jsonb)
            ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
            """, new { SiteKey, json = JsonSerializer.Serialize(value, Json) });
        (_site, _siteLoadedAt) = (value, clock.GetUtcNow());
    }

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
