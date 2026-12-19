using System.Text.Json;
using Bytelog.Api.Auth;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Csp;

/// <param name="Mode"><see cref="CspRules.Enforce"/> or <see cref="CspRules.ReportOnly"/>.</param>
/// <param name="Sources">The admin's origins per directive (<see cref="CspRules.Directives"/>).</param>
public sealed record CspSettings(string Mode, Dictionary<string, string[]> Sources)
{
    public static CspSettings Default => new(CspRules.Enforce, CspRules.Directives.ToDictionary(d => d, _ => Array.Empty<string>()));
}

/// <summary>The policy's admin part in site_settings (key "csp"), cached for a few seconds.</summary>
public sealed class CspSettingsStore(NpgsqlDataSource db, TimeProvider clock, OAuthCredentialStore credentials)
{
    private const string Key = "csp";
    private static readonly TimeSpan Ttl = TimeSpan.FromSeconds(10);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private CspSettings? _cached;
    private DateTimeOffset _loadedAt;

    /// <summary>
    /// Where each SNS provider's profile pictures come from, as its sign-in handler maps them into
    /// the avatar/picture claim that becomes the account's picture (ExternalAuthEndpoints). Only
    /// these two map one: Naver's profile_image (phinf.pstatic.net, ssl.pstatic.net) and
    /// LinkedIn's OpenID userinfo picture (media.licdn.com). The other handlers map no picture.
    /// </summary>
    public static readonly IReadOnlyDictionary<string, string[]> AvatarHosts = new Dictionary<string, string[]>
    {
        ["naver"] = ["https://*.pstatic.net"],
        ["linkedin"] = ["https://media.licdn.com"],
    };

    public async Task<CspSettings> GetAsync()
    {
        if (_cached is { } c && clock.GetUtcNow() - _loadedAt < Ttl) return c;
        await using var conn = await db.OpenConnectionAsync();
        var json = await conn.ExecuteScalarAsync<string?>("SELECT value::text FROM site_settings WHERE key = @Key", new { Key });
        var value = Clean(json is null ? null : JsonSerializer.Deserialize<CspSettings>(json, Json));
        (_cached, _loadedAt) = (value, clock.GetUtcNow());
        return value;
    }

    public async Task SetAsync(CspSettings value)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO site_settings (key, value) VALUES (@Key, @json::jsonb)
            ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
            """, new { Key, json = JsonSerializer.Serialize(value, Json) });
        (_cached, _loadedAt) = (value, clock.GetUtcNow());
    }

    /// <summary>Sources nobody edits: profile-picture hosts of the configured SNS providers.</summary>
    public IReadOnlyDictionary<string, string[]> BuiltIn()
    {
        var img = AvatarHosts.Where(p => credentials.IsConfigured(p.Key)).SelectMany(p => p.Value).Distinct().ToArray();
        return CspRules.Directives.ToDictionary(d => d, d => d == "img-src" ? img : []);
    }

    /// <summary>Whatever is stored goes through the same rules again before it reaches a header.</summary>
    private static CspSettings Clean(CspSettings? stored)
    {
        if (stored is null) return CspSettings.Default;
        var sources = CspRules.Directives.ToDictionary(d => d, d =>
            (stored.Sources?.GetValueOrDefault(d) ?? [])
                .Select(s => CspRules.Normalize(s).Value).OfType<string>().Distinct().Take(CspRules.MaxPerDirective).ToArray());
        return new(stored.Mode == CspRules.ReportOnly ? CspRules.ReportOnly : CspRules.Enforce, sources);
    }
}
