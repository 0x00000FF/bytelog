using System.Security.Cryptography;
using System.Text.Json;
using Bytelog.Api.Security;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Auth;

/// <param name="Authority">OpenID Connect only: the issuer URL; with <paramref name="DisplayName"/> and space-separated <paramref name="Scopes"/>.</param>
/// <param name="TeamId">Sign in with Apple only: the developer team, and the <paramref name="KeyId"/> of the private key
/// that <paramref name="ClientSecret"/> then holds (PKCS #8 PEM); the client secret Apple wants is signed from it.</param>
public sealed record OAuthCredential(string ClientId, string ClientSecret, string? Authority = null, string? DisplayName = null, string? Scopes = null,
    string? TeamId = null, string? KeyId = null);

/// <summary>Drops a provider's cached handler options so the next request rebuilds them.</summary>
public sealed record ProviderOptionsReset(string Key, Action<IServiceProvider> Reset);

/// <summary>
/// OAuth client credentials entered on the admin page, sealed in oauth_credentials and held in
/// memory decrypted. Handler options read from here, so a change applies without a restart.
/// Changes made through another instance are picked up on that instance's next start.
/// </summary>
public sealed class OAuthCredentialStore(
    NpgsqlDataSource db, SecretBox box, IServiceProvider services,
    IEnumerable<ProviderOptionsReset> resets, ILogger<OAuthCredentialStore> log)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly SemaphoreSlim _write = new(1, 1);
    private volatile Dictionary<string, OAuthCredential> _current = [];

    public OAuthCredential? Get(string key) => _current.GetValueOrDefault(key);

    public bool IsConfigured(string key) => _current.ContainsKey(key);

    public async Task LoadAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<(string Provider, byte[] Sealed)>("SELECT provider, sealed FROM oauth_credentials");
        var loaded = new Dictionary<string, OAuthCredential>();
        foreach (var (provider, value) in rows)
        {
            try
            {
                if (JsonSerializer.Deserialize<OAuthCredential>(box.Open(value, Aad(provider)), Json) is { } c) loaded[provider] = c;
            }
            catch (Exception e) when (e is CryptographicException or JsonException)
            {
                log.LogError("OAuth credentials for {Provider} cannot be decrypted with the current key; treating it as not configured.", provider);
            }
        }
        _current = loaded;
        foreach (var r in resets) r.Reset(services);
    }

    /// <param name="clientSecret">null keeps the stored secret.</param>
    /// <param name="oidc">For the OpenID Connect provider: issuer, display name and scopes.</param>
    /// <param name="apple">For Sign in with Apple: team and key ids (the secret is then the private key).</param>
    public async Task SetAsync(string key, string clientId, string? clientSecret, long? editorId,
        (string Authority, string DisplayName, string Scopes)? oidc = null, (string TeamId, string KeyId)? apple = null)
    {
        await _write.WaitAsync();
        try
        {
            var secret = clientSecret ?? Get(key)?.ClientSecret ?? throw new ArgumentException("A client secret is required.");
            var value = new OAuthCredential(clientId, secret, oidc?.Authority, oidc?.DisplayName, oidc?.Scopes, apple?.TeamId, apple?.KeyId);
            var sealedValue = box.Seal(JsonSerializer.SerializeToUtf8Bytes(value, Json), Aad(key));
            await using var conn = await db.OpenConnectionAsync();
            await conn.ExecuteAsync("""
                INSERT INTO oauth_credentials (provider, sealed, updated_by) VALUES (@key, @sealedValue, @editorId)
                ON CONFLICT (provider) DO UPDATE SET sealed = excluded.sealed, updated_by = excluded.updated_by, updated_at = now()
                """, new { key, sealedValue, editorId });
            _current = new Dictionary<string, OAuthCredential>(_current) { [key] = value };
            ResetOptions(key);
        }
        finally { _write.Release(); }
    }

    public async Task RemoveAsync(string key)
    {
        await _write.WaitAsync();
        try
        {
            await using var conn = await db.OpenConnectionAsync();
            await conn.ExecuteAsync("DELETE FROM oauth_credentials WHERE provider = @key", new { key });
            var next = new Dictionary<string, OAuthCredential>(_current);
            next.Remove(key);
            _current = next;
            ResetOptions(key);
        }
        finally { _write.Release(); }
    }

    private void ResetOptions(string key)
    {
        foreach (var r in resets.Where(r => r.Key == key)) r.Reset(services);
    }

    private static string Aad(string provider) => $"bytelog:oauth:{provider}";
}
