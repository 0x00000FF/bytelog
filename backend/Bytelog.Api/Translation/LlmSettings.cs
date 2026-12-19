using System.Text.Json;
using Bytelog.Api.Security;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Translation;

/// <summary>The LLM that translates posts, set on the admin page. The API key is sealed (SecretBox).</summary>
public sealed record LlmSettings(bool Enabled, string Model, string? ApiKeySealed)
{
    public const string Provider = "anthropic";
    public const string DefaultModel = "claude-opus-5-5";
    public static readonly string[] Models = [DefaultModel, "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"];
    public static readonly LlmSettings Default = new(false, DefaultModel, null);

    /// <summary>Translations run: switched on and a key to call with.</summary>
    public bool Configured => Enabled && ApiKeySealed is not null;
}

/// <summary>What the admin page shows: everything but the key, which is only "set" or not.</summary>
public sealed record LlmSettingsDto(bool Enabled, string Provider, string Model, bool ApiKeySet, bool Configured);

public sealed class LlmSettingsStore(NpgsqlDataSource db, SecretBox box)
{
    private const string Key = "llm";
    private const string Aad = "bytelog:llm:anthropic";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public async Task<LlmSettings> GetAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        var json = await conn.ExecuteScalarAsync<string?>("SELECT value::text FROM site_settings WHERE key = @Key", new { Key });
        var s = json is null ? null : JsonSerializer.Deserialize<LlmSettings>(json, Json);
        return s ?? LlmSettings.Default;
    }

    public static LlmSettingsDto ToDto(LlmSettings s) =>
        new(s.Enabled, LlmSettings.Provider, s.Model, s.ApiKeySealed is not null, s.Configured);

    /// <param name="apiKey">null keeps the stored key; "" removes it.</param>
    public async Task<LlmSettings> SetAsync(bool enabled, string model, string? apiKey)
    {
        var current = await GetAsync();
        var sealedKey = apiKey is null ? current.ApiKeySealed
            : apiKey.Length == 0 ? null
            : Convert.ToBase64String(box.Seal(System.Text.Encoding.UTF8.GetBytes(apiKey), Aad));
        var value = new LlmSettings(enabled, model, sealedKey);
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO site_settings (key, value) VALUES (@Key, @json::jsonb)
            ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
            """, new { Key, json = JsonSerializer.Serialize(value, Json) });
        return value;
    }

    /// <summary>The API key in the clear, for one call. Never log it.</summary>
    public string? OpenKey(LlmSettings s) =>
        s.ApiKeySealed is null ? null : System.Text.Encoding.UTF8.GetString(box.Open(Convert.FromBase64String(s.ApiKeySealed), Aad));
}
