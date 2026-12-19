using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Bytelog.Api.Security;
using Dapper;
using Npgsql;

namespace Bytelog.Api.YouTube;

/// <summary>Where the YouTube Data API v3 is called. Tests point it at a local stand-in.</summary>
public sealed class YouTubeOptions
{
    public const string Section = "YouTube";
    public string ApiBase { get; set; } = "https://www.googleapis.com/youtube/v3";
}

/// <summary>What the admin page sees: only whether a key is set, never the key.</summary>
public sealed record YouTubeSettingsDto(bool ApiKeySet);

/// <summary>
/// The YouTube Data API key for the editor's video search, set on the admin page and kept in
/// site_settings sealed with <see cref="SecretBox"/> (the database alone doesn't reveal it).
/// </summary>
public sealed class YouTubeSettingsStore(NpgsqlDataSource db, SecretBox box)
{
    private const string Key = "youtube";
    internal const string Aad = "bytelog:youtube:api-key";
    public const int MaxApiKeyLength = 200;
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    internal sealed class Stored
    {
        public string? ApiKeySealed { get; set; }
    }

    /// <summary>A plausible key: 1–200 printable characters without spaces.</summary>
    public static bool IsKey(string? key) => key is { Length: > 0 and <= MaxApiKeyLength } && key.All(c => c > ' ' && c < 0x7f);

    internal static string? SealedOf(string? json) =>
        json is null ? null : JsonSerializer.Deserialize<Stored>(json, Json)?.ApiKeySealed is { Length: > 0 } s ? s : null;

    private async Task<string?> SealedAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        return SealedOf(await conn.ExecuteScalarAsync<string?>("SELECT value::text FROM site_settings WHERE key = @Key", new { Key }));
    }

    public async Task<YouTubeSettingsDto> GetAsync() => new(await SealedAsync() is not null);

    /// <summary>Saves a new key (sealed), or removes it with null.</summary>
    public async Task SetKeyAsync(string? apiKey)
    {
        var json = JsonSerializer.Serialize(new Stored
        {
            ApiKeySealed = apiKey is null ? null : Convert.ToBase64String(box.Seal(Encoding.UTF8.GetBytes(apiKey), Aad)),
        }, Json);
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO site_settings (key, value) VALUES (@Key, @json::jsonb)
            ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
            """, new { Key, json });
    }

    /// <summary>The key in the clear, for one call; null when none is set (or it can't be opened). Never log it.</summary>
    public async Task<string?> OpenKeyAsync() => Open(await SealedAsync());

    internal string? Open(string? sealedKey)
    {
        if (sealedKey is null) return null;
        try
        {
            return Encoding.UTF8.GetString(box.Open(Convert.FromBase64String(sealedKey), Aad));
        }
        catch (Exception e) when (e is CryptographicException or FormatException)
        {
            return null;   // sealed under another secret key: as good as not set
        }
    }

    internal string SealForTest(string key) => Convert.ToBase64String(box.Seal(Encoding.UTF8.GetBytes(key), Aad));
}
