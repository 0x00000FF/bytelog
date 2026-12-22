using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Bytelog.Api.Security;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Captcha;

/// <summary>The challenges a guest may be asked to pass before a comment or guestbook entry is stored.</summary>
public static partial class CaptchaProviders
{
    public const string None = "none";
    public const string Turnstile = "turnstile";
    public const string HCaptcha = "hcaptcha";
    public const string ReCaptcha = "recaptcha";
    public static readonly string[] All = [Turnstile, HCaptcha, ReCaptcha];

    public static bool IsKnown(string? provider) => provider is not null && All.Contains(provider);

    /// <summary>
    /// The origins the provider's widget needs in the pages' policy, per directive. They go into the
    /// policy only while the provider is in use (and are shown with it on the admin's CSP page).
    /// </summary>
    public static IReadOnlyDictionary<string, string[]> CspSources(string provider) => provider switch
    {
        Turnstile => new Dictionary<string, string[]>
        {
            ["script-src"] = ["https://challenges.cloudflare.com"],
            ["frame-src"] = ["https://challenges.cloudflare.com"],
        },
        HCaptcha => new Dictionary<string, string[]>
        {
            ["script-src"] = ["https://hcaptcha.com", "https://*.hcaptcha.com"],
            ["frame-src"] = ["https://hcaptcha.com", "https://*.hcaptcha.com"],
            ["style-src"] = ["https://hcaptcha.com", "https://*.hcaptcha.com"],
            ["connect-src"] = ["https://hcaptcha.com", "https://*.hcaptcha.com"],
        },
        ReCaptcha => new Dictionary<string, string[]>
        {
            ["script-src"] = ["https://www.google.com/recaptcha/", "https://www.gstatic.com/recaptcha/"],
            ["frame-src"] = ["https://www.google.com/recaptcha/", "https://recaptcha.google.com/recaptcha/"],
        },
        _ => new Dictionary<string, string[]>(),
    };

    /// <summary>The admin's sources with the provider's added (nothing added when none is in use).</summary>
    public static IReadOnlyDictionary<string, string[]> WithCsp(IReadOnlyDictionary<string, string[]> sources, string? provider)
    {
        if (!IsKnown(provider)) return sources;
        var merged = sources.ToDictionary(kv => kv.Key, kv => kv.Value);
        foreach (var (directive, origins) in CspSources(provider!))
            merged[directive] = [.. merged.GetValueOrDefault(directive) ?? [], .. origins];
        return merged;
    }

    [GeneratedRegex(@"^[A-Za-z0-9_\-]{1,200}$")]
    private static partial Regex SiteKeyPattern();

    public const int MaxSecretLength = 200;

    /// <summary>A site key: what the providers issue (letters, digits, '-' and '_'), at most 200 characters.</summary>
    public static bool IsSiteKey(string? key) => key is not null && SiteKeyPattern().IsMatch(key);

    /// <summary>A secret: 1–200 printable characters without spaces.</summary>
    public static bool IsSecret(string? secret) => secret is { Length: > 0 and <= MaxSecretLength } && secret.All(c => c > ' ' && c < 0x7f);
}

/// <summary>Where answers are verified. Tests point these at a local stand-in.</summary>
public sealed class CaptchaOptions
{
    public const string Section = "Captcha";
    public string TurnstileVerify { get; set; } = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
    public string HCaptchaVerify { get; set; } = "https://api.hcaptcha.com/siteverify";
    public string ReCaptchaVerify { get; set; } = "https://www.google.com/recaptcha/api/siteverify";
}

/// <param name="Configured">Keys are stored (the secret never leaves the server).</param>
public sealed record CaptchaKeyDto(string Provider, bool Configured, string? SiteKey);
/// <param name="Provider">"none" or one of <see cref="CaptchaProviders.All"/>.</param>
/// <param name="Comments">Guests answer it before commenting on posts.</param>
/// <param name="Guestbook">Guests answer it before writing in the guestbook (entries and replies).</param>
public sealed record CaptchaSettingsDto(string Provider, bool Comments, bool Guestbook, IReadOnlyList<CaptchaKeyDto> Keys);
public sealed record CaptchaSettingsInput(string? Provider, bool Comments, bool Guestbook);
/// <param name="Secret">Empty keeps the stored secret.</param>
public sealed record CaptchaKeyInput(string? SiteKey, string? Secret);
/// <summary>What the pages need to show the challenge: only while it is asked somewhere.</summary>
public sealed record PublicCaptchaDto(string Provider, string SiteKey, bool Comments, bool Guestbook);

/// <summary>
/// The admin's choice of challenge and each provider's keys, in site_settings; secrets sealed with
/// <see cref="SecretBox"/>. Kept in memory for a few seconds; saving replaces the cached copy.
/// </summary>
public sealed class CaptchaStore(NpgsqlDataSource db, SecretBox box, TimeProvider clock)
{
    private const string Key = "captcha";
    private static readonly TimeSpan Ttl = TimeSpan.FromSeconds(10);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly SemaphoreSlim _write = new(1, 1);
    private Stored? _cached;
    private DateTimeOffset _loadedAt;

    internal sealed record StoredKey(string SiteKey, string SecretSealed);

    internal sealed record Stored(string Provider, bool Comments, bool Guestbook, Dictionary<string, StoredKey> Keys)
    {
        public static readonly Stored Empty = new(CaptchaProviders.None, false, false, []);
    }

    private static string Aad(string provider) => $"bytelog:captcha:{provider}";

    private async Task<Stored> LoadAsync()
    {
        if (_cached is { } cached && clock.GetUtcNow() - _loadedAt < Ttl) return cached;
        await using var conn = await db.OpenConnectionAsync();
        var json = await conn.ExecuteScalarAsync<string?>("SELECT value::text FROM site_settings WHERE key = @Key", new { Key });
        Stored value;
        try
        {
            value = json is null ? Stored.Empty : JsonSerializer.Deserialize<Stored>(json, Json) ?? Stored.Empty;
        }
        catch (JsonException)
        {
            value = Stored.Empty;
        }
        value = value with { Keys = new Dictionary<string, StoredKey>((value.Keys ?? []).Where(k => CaptchaProviders.IsKnown(k.Key))) };
        (_cached, _loadedAt) = (value, clock.GetUtcNow());
        return value;
    }

    private async Task SaveAsync(Stored value)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO site_settings (key, value) VALUES (@Key, @json::jsonb)
            ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
            """, new { Key, json = JsonSerializer.Serialize(value, Json) });
        (_cached, _loadedAt) = (value, clock.GetUtcNow());
    }

    public async Task<CaptchaSettingsDto> GetAsync()
    {
        var s = await LoadAsync();
        return new(s.Provider, s.Comments, s.Guestbook,
            CaptchaProviders.All.Select(p => new CaptchaKeyDto(p, s.Keys.ContainsKey(p), s.Keys.GetValueOrDefault(p)?.SiteKey)).ToList());
    }

    /// <summary>The challenge in use: a provider is chosen, its keys are stored and some place asks for it.</summary>
    public async Task<PublicCaptchaDto?> ActiveAsync()
    {
        var s = await LoadAsync();
        return CaptchaProviders.IsKnown(s.Provider) && s.Keys.TryGetValue(s.Provider, out var k) && (s.Comments || s.Guestbook)
            ? new PublicCaptchaDto(s.Provider, k.SiteKey, s.Comments, s.Guestbook)
            : null;
    }

    /// <summary>A provider's secret in the clear, for one verification; null when none (or it can't be opened). Never log it.</summary>
    public async Task<string?> OpenSecretAsync(string provider)
    {
        if ((await LoadAsync()).Keys.GetValueOrDefault(provider) is not { } k) return null;
        try
        {
            return Encoding.UTF8.GetString(box.Open(Convert.FromBase64String(k.SecretSealed), Aad(provider)));
        }
        catch (Exception e) when (e is CryptographicException or FormatException)
        {
            return null;
        }
    }

    public async Task<bool> IsConfiguredAsync(string provider) => (await LoadAsync()).Keys.ContainsKey(provider);

    public async Task SetChoiceAsync(string provider, bool comments, bool guestbook) =>
        await Locked(async () => await SaveAsync((await Fresh()) with { Provider = provider, Comments = comments, Guestbook = guestbook }));

    /// <param name="secret">null keeps the stored secret.</param>
    public async Task SetKeyAsync(string provider, string siteKey, string? secret) => await Locked(async () =>
    {
        var s = await Fresh();
        var sealedSecret = secret is not null
            ? Convert.ToBase64String(box.Seal(Encoding.UTF8.GetBytes(secret), Aad(provider)))
            : s.Keys.GetValueOrDefault(provider)?.SecretSealed ?? throw new ArgumentException("A secret is required.");
        await SaveAsync(s with { Keys = new(s.Keys) { [provider] = new StoredKey(siteKey, sealedSecret) } });
    });

    /// <summary>Removing the keys of the provider in use turns the challenge off.</summary>
    public async Task RemoveKeyAsync(string provider) => await Locked(async () =>
    {
        var s = await Fresh();
        var keys = new Dictionary<string, StoredKey>(s.Keys);
        keys.Remove(provider);
        await SaveAsync(s with { Keys = keys, Provider = s.Provider == provider ? CaptchaProviders.None : s.Provider });
    });

    private async Task<Stored> Fresh()
    {
        _cached = null;
        return await LoadAsync();
    }

    private async Task Locked(Func<Task> fn)
    {
        await _write.WaitAsync();
        try { await fn(); } finally { _write.Release(); }
    }
}

/// <summary>Where a guest writes: comments on posts, or the guestbook.</summary>
public enum CaptchaPlace { Comments, Guestbook }

/// <summary>
/// Checks a guest's answer with the provider in use. Only the answer and our secret are sent (and
/// hCaptcha's site key); nothing about the guest. An answer is good for one check, which the provider
/// enforces, so this runs last, when everything else about the entry has been accepted.
/// </summary>
public sealed class CaptchaVerifier(
    IHttpClientFactory http, CaptchaStore store, Microsoft.Extensions.Options.IOptions<CaptchaOptions> options, ILogger<CaptchaVerifier> log)
{
    public const string ClientName = "captcha";
    public const int MaxTokenLength = 8192;
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(8);

    public static void Add(IServiceCollection services, IConfiguration config)
    {
        services.Configure<CaptchaOptions>(config.GetSection(CaptchaOptions.Section));
        services.AddSingleton<CaptchaStore>();
        services.AddSingleton<CaptchaVerifier>();
        services.AddHttpClient(ClientName, c => c.Timeout = Timeout);
    }

    /// <summary>Null when the entry may be stored: no challenge here, or a good answer. Otherwise an error code.</summary>
    public async Task<string?> CheckAsync(CaptchaPlace place, string? token, CancellationToken ct = default)
    {
        if (await store.ActiveAsync() is not { } active) return null;
        if (place == CaptchaPlace.Comments ? !active.Comments : !active.Guestbook) return null;
        if (string.IsNullOrWhiteSpace(token)) return "captcha.required";
        if (token.Length > MaxTokenLength || token.Any(c => c <= ' ' || c >= 0x7f)) return "captcha.failed";
        if (await store.OpenSecretAsync(active.Provider) is not { } secret) return "captcha.unavailable";

        var o = options.Value;
        var url = active.Provider switch
        {
            CaptchaProviders.Turnstile => o.TurnstileVerify,
            CaptchaProviders.HCaptcha => o.HCaptchaVerify,
            _ => o.ReCaptchaVerify,
        };
        return await AskAsync(http.CreateClient(ClientName), url, secret, token,
            active.Provider == CaptchaProviders.HCaptcha ? active.SiteKey : null, active.Provider, log, ct);
    }

    /// <summary>One siteverify call: null for a good answer, "captcha.failed" or "captcha.unavailable".</summary>
    internal static async Task<string?> AskAsync(HttpClient client, string url, string secret, string token, string? siteKey,
        string provider, ILogger log, CancellationToken ct)
    {
        var form = new Dictionary<string, string> { ["secret"] = secret, ["response"] = token };
        if (siteKey is not null) form["sitekey"] = siteKey;
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(Timeout);
            using var res = await client.PostAsync(url, new FormUrlEncodedContent(form), cts.Token);
            if (!res.IsSuccessStatusCode)
            {
                log.LogWarning("Captcha verification by {Provider} answered {Status}.", provider, (int)res.StatusCode);
                return "captcha.unavailable";
            }
            await using var body = await res.Content.ReadAsStreamAsync(cts.Token);
            using var doc = await JsonDocument.ParseAsync(body, cancellationToken: cts.Token);
            return doc.RootElement.ValueKind == JsonValueKind.Object
                   && doc.RootElement.TryGetProperty("success", out var success) && success.ValueKind == JsonValueKind.True
                ? null
                : "captcha.failed";
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException or JsonException)
        {
            if (ct.IsCancellationRequested) throw;
            log.LogWarning("Captcha verification by {Provider} failed: {Error}.", provider, e.GetType().Name);
            return "captcha.unavailable";
        }
    }
}
