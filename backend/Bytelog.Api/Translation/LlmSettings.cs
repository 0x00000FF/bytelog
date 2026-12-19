using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Bytelog.Api.Security;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Translation;

/// <summary>The LLM providers translation can use, and where each one is called.</summary>
public static class LlmProviders
{
    public const string Anthropic = "anthropic";
    public const string OpenAi = "openai";
    public const string Gemini = "gemini";
    public const string DeepSeek = "deepseek";
    public const string Glm = "glm";
    public const string OpenAiCompatible = "openai_compatible";
    /// <summary>A coding-agent CLI on the server (Translation:Agents), run headless.</summary>
    public const string Agent = "agent";

    public static readonly string[] All = [Anthropic, OpenAi, Gemini, DeepSeek, Glm, OpenAiCompatible, Agent];

    public const string RegionGlobal = "global";
    public const string RegionChina = "china";
    public static readonly string[] Regions = [RegionGlobal, RegionChina];

    public const string AnthropicDefaultModel = "claude-opus-5-5";

    public const string OpenAiBaseUrl = "https://api.openai.com/v1";
    public const string GeminiBaseUrl = "https://generativelanguage.googleapis.com/v1beta";
    public const string DeepSeekBaseUrl = "https://api.deepseek.com";
    public const string GlmGlobalBaseUrl = "https://api.z.ai/api/paas/v4";
    public const string GlmChinaBaseUrl = "https://open.bigmodel.cn/api/paas/v4";

    public const int MaxModelLength = 200;
    public const int MaxBaseUrlLength = 500;

    public static bool IsProvider(string? p) => p is not null && All.Contains(p);

    /// <summary>Every provider but a self-hosted OpenAI-compatible server and a server agent needs a key.</summary>
    public static bool RequiresKey(string provider) => provider is not (OpenAiCompatible or Agent);

    /// <summary>A server agent may go without a model (its own default).</summary>
    public static bool RequiresModel(string provider) => provider != Agent;

    /// <summary>The API root for a provider (null for Anthropic, whose SDK knows it).</summary>
    public static string? BaseUrlFor(string provider, string region, string? customBaseUrl) => provider switch
    {
        OpenAi => OpenAiBaseUrl,
        Gemini => GeminiBaseUrl,
        DeepSeek => DeepSeekBaseUrl,
        Glm => region == RegionChina ? GlmChinaBaseUrl : GlmGlobalBaseUrl,
        OpenAiCompatible => customBaseUrl,
        _ => null,
    };

    /// <summary>A model id: 1–200 characters, no whitespace or control characters.</summary>
    public static bool IsModelId(string? model) =>
        model is { Length: > 0 and <= MaxModelLength } && !model.Any(c => char.IsWhiteSpace(c) || char.IsControl(c));

    /// <summary>
    /// An admin-given API root: absolute http(s), a host, no credentials, query or fragment. Returns it
    /// without trailing slashes, or null when it is not acceptable.
    /// </summary>
    public static string? NormalizeBaseUrl(string? raw)
    {
        var s = raw?.Trim().TrimEnd('/');
        if (string.IsNullOrEmpty(s) || s.Length > MaxBaseUrlLength || s.Any(c => char.IsWhiteSpace(c) || char.IsControl(c))) return null;
        if (!Uri.TryCreate(s, UriKind.Absolute, out var uri)) return null;
        if (uri.Scheme is not ("http" or "https") || string.IsNullOrEmpty(uri.Host)) return null;
        if (uri.UserInfo.Length > 0 || uri.Query.Length > 0 || uri.Fragment.Length > 0 || s.Contains('?') || s.Contains('#')) return null;
        return s;
    }
}

/// <summary>
/// The LLM that translates posts, set on the admin page. API keys are kept per provider (sealed with
/// SecretBox), so switching providers loses none; each provider also remembers its last model.
/// </summary>
public sealed record LlmSettings(
    bool Enabled, string Provider, string Model, string? BaseUrl, string Region,
    IReadOnlyDictionary<string, string> Keys, IReadOnlyDictionary<string, string> Models, string? Agent = null)
{
    public const string DefaultModel = LlmProviders.AnthropicDefaultModel;

    public static readonly LlmSettings Default = new(false, LlmProviders.Anthropic, DefaultModel, null, LlmProviders.RegionGlobal,
        new Dictionary<string, string>(), new Dictionary<string, string> { [LlmProviders.Anthropic] = DefaultModel });

    public bool HasKey(string provider) => Keys.ContainsKey(provider);

    /// <summary>The chosen provider can be called: a model, a key where one is needed, an address where one is needed.</summary>
    public bool Usable =>
        (LlmProviders.IsModelId(Model) || (!LlmProviders.RequiresModel(Provider) && Model.Length == 0))
        && (Provider != LlmProviders.Agent || Agent is not null)
        && (!LlmProviders.RequiresKey(Provider) || HasKey(Provider))
        && (Provider != LlmProviders.OpenAiCompatible || BaseUrl is not null);

    /// <summary>Translations run: switched on and callable.</summary>
    public bool Configured => Enabled && Usable;
}

/// <summary>One provider as the admin page sees it: whether a key is set, and the model last used with it.</summary>
public sealed record LlmProviderDto(bool ApiKeySet, string? Model);

/// <summary>What the admin page shows: everything but the keys, which are only "set" or not.</summary>
public sealed record LlmSettingsDto(
    bool Enabled, string Provider, string Model, string? BaseUrl, string Region,
    Dictionary<string, LlmProviderDto> Providers, string? Agent, IReadOnlyList<AgentDto> Agents, bool Configured);

/// <summary>A resolved call: provider, model, the key in the clear (never log it), the API root, the server agent.</summary>
/// <param name="ApiKey">For a Claude Code agent: the saved Anthropic key, if any.</param>
public sealed record LlmTarget(string Provider, string Model, string? ApiKey, string? BaseUrl, string? Agent = null)
{
    /// <summary>What a translation row records as its model: provider:model (agent:id or agent:id:model).</summary>
    public string Label => Provider == LlmProviders.Agent
        ? $"{Provider}:{Agent}" + (Model.Length > 0 ? $":{Model}" : "")
        : $"{Provider}:{Model}";

    public override string ToString() => Label;   // never the key
}

public sealed class LlmSettingsStore(NpgsqlDataSource db, SecretBox box)
{
    private const string Key = "llm";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>The stored JSON. Before providers it was <c>{ enabled, model, apiKeySealed }</c> (Anthropic only).</summary>
    internal sealed class Stored
    {
        public bool Enabled { get; set; }
        public string? Provider { get; set; }
        public string? Model { get; set; }
        public string? BaseUrl { get; set; }
        public string? Region { get; set; }
        public Dictionary<string, string>? Keys { get; set; }
        public Dictionary<string, string>? Models { get; set; }
        public string? Agent { get; set; }
        /// <summary>The old single Anthropic key; read, never written.</summary>
        [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
        public string? ApiKeySealed { get; set; }
    }

    /// <summary>Reads stored JSON of either shape. Unknown providers and bad values fall back to defaults.</summary>
    internal static LlmSettings FromJson(string? json)
    {
        var s = json is null ? null : JsonSerializer.Deserialize<Stored>(json, Json);
        if (s is null) return LlmSettings.Default;
        var provider = LlmProviders.IsProvider(s.Provider) ? s.Provider! : LlmProviders.Anthropic;
        var keys = (s.Keys ?? []).Where(kv => LlmProviders.IsProvider(kv.Key) && kv.Value.Length > 0)
            .ToDictionary(kv => kv.Key, kv => kv.Value);
        // The old shape's key was Anthropic's, sealed with the same AAD Anthropic's key uses now.
        if (s.ApiKeySealed is { Length: > 0 } legacy) keys.TryAdd(LlmProviders.Anthropic, legacy);
        var models = (s.Models ?? []).Where(kv => LlmProviders.IsProvider(kv.Key) && LlmProviders.IsModelId(kv.Value))
            .ToDictionary(kv => kv.Key, kv => kv.Value);
        var model = LlmProviders.IsModelId(s.Model) ? s.Model!
            : models.GetValueOrDefault(provider) ?? (provider == LlmProviders.Anthropic ? LlmSettings.DefaultModel : "");
        var agent = s.Agent is { Length: > 0 and <= 40 } a ? a : null;
        if (model.Length > 0) models.TryAdd(provider, model);
        var region = LlmProviders.Regions.Contains(s.Region) ? s.Region! : LlmProviders.RegionGlobal;
        return new LlmSettings(s.Enabled, provider, model, LlmProviders.NormalizeBaseUrl(s.BaseUrl), region, keys, models, agent);
    }

    internal static string ToJson(LlmSettings s) => JsonSerializer.Serialize(new Stored
    {
        Enabled = s.Enabled, Provider = s.Provider, Model = s.Model, BaseUrl = s.BaseUrl, Region = s.Region,
        Keys = new(s.Keys), Models = new(s.Models), Agent = s.Agent,
    }, Json);

    public async Task<LlmSettings> GetAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        return FromJson(await conn.ExecuteScalarAsync<string?>("SELECT value::text FROM site_settings WHERE key = @Key", new { Key }));
    }

    /// <param name="agents">The configured server agents (Translation:Agents) and whether each is installed.</param>
    public static LlmSettingsDto ToDto(LlmSettings s, IReadOnlyList<AgentDto> agents) => new(
        s.Enabled, s.Provider, s.Model, s.BaseUrl, s.Region,
        LlmProviders.All.ToDictionary(p => p, p => new LlmProviderDto(s.HasKey(p), s.Models.GetValueOrDefault(p))),
        s.Agent, agents,
        s.Configured && (s.Provider != LlmProviders.Agent || agents.Any(a => a.Id == s.Agent && a.Available)));

    /// <summary>
    /// The AAD ties a sealed key to its provider. An OpenAI-compatible server's key is also tied to the
    /// address it was saved for, so pointing the settings elsewhere cannot send it to another server.
    /// Anthropic's AAD is the one the single key had before providers.
    /// </summary>
    internal static string Aad(string provider, string? baseUrl) =>
        provider == LlmProviders.OpenAiCompatible ? $"bytelog:llm:{provider}:{baseUrl}" : $"bytelog:llm:{provider}";

    /// <summary>Saves the settings. The key, if given, is the chosen provider's.</summary>
    /// <param name="apiKey">null keeps the stored key; "" removes it.</param>
    /// <param name="baseUrl">Used for openai_compatible; other providers keep the stored one.</param>
    /// <param name="region">Used for glm; other providers keep the stored one.</param>
    /// <param name="agent">Used for agent; other providers keep the stored one.</param>
    public async Task<LlmSettings> SetAsync(bool enabled, string provider, string model, string? baseUrl, string? region, string? apiKey,
        string? agent = null)
    {
        var current = await GetAsync();
        var keys = new Dictionary<string, string>(current.Keys);
        var newBaseUrl = provider == LlmProviders.OpenAiCompatible ? baseUrl : current.BaseUrl;
        // A self-hosted server's key stays with the address it was given for.
        if (newBaseUrl != current.BaseUrl) keys.Remove(LlmProviders.OpenAiCompatible);
        if (apiKey is { Length: 0 }) keys.Remove(provider);
        else if (apiKey is not null)
            keys[provider] = Convert.ToBase64String(box.Seal(Encoding.UTF8.GetBytes(apiKey), Aad(provider, newBaseUrl)));

        var models = new Dictionary<string, string>(current.Models);
        if (model.Length > 0) models[provider] = model;
        else models.Remove(provider);
        var value = new LlmSettings(enabled, provider, model, newBaseUrl,
            provider == LlmProviders.Glm && region is not null ? region : current.Region, keys, models,
            provider == LlmProviders.Agent && agent is not null ? agent : current.Agent);
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO site_settings (key, value) VALUES (@Key, @json::jsonb)
            ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
            """, new { Key, json = ToJson(value) });
        return value;
    }

    /// <summary>A provider's API key in the clear, for one call. Never log it.</summary>
    public string? OpenKey(LlmSettings s, string provider)
    {
        if (!s.Keys.TryGetValue(provider, out var sealedKey)) return null;
        try
        {
            return Encoding.UTF8.GetString(box.Open(Convert.FromBase64String(sealedKey), Aad(provider, s.BaseUrl)));
        }
        catch (Exception e) when (e is CryptographicException or FormatException)
        {
            return null;   // sealed under another secret key or address: as good as not set
        }
    }

    /// <summary>The saved settings as a call, whether or not translation is switched on; null when it can't be made.</summary>
    public LlmTarget? Target(LlmSettings s)
    {
        if (!s.Usable) return null;
        // A Claude Code agent runs with the saved Anthropic key when there is one (else the server user's own login).
        if (s.Provider == LlmProviders.Agent) return new LlmTarget(s.Provider, s.Model, OpenKey(s, LlmProviders.Anthropic), null, s.Agent);
        var key = OpenKey(s, s.Provider);
        if (key is null && LlmProviders.RequiresKey(s.Provider)) return null;
        return new LlmTarget(s.Provider, s.Model, key, LlmProviders.BaseUrlFor(s.Provider, s.Region, s.BaseUrl));
    }
}
