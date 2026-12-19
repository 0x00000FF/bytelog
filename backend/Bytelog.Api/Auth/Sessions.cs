using System.Security.Claims;
using Bytelog.Api.Http;
using Dapper;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.Extensions.Caching.Memory;
using Npgsql;

namespace Bytelog.Api.Auth;

public sealed record SessionDto(Guid Id, DateTime CreatedAt, DateTime LastSeenAt, string? Ip, string? UserAgent, bool Current);

/// <summary>What a live session says about its user right now.</summary>
public sealed record SessionState(long UserId, string Username, string Kind, string? Provider, bool IsAdmin, bool Valid, DateTime LastSeenAt);

/// <summary>
/// Server-side sessions behind the auth cookie. The cookie carries a session id; each request
/// checks it (cached for <see cref="CacheFor"/>), so revoking a session, suspending a user or
/// changing a role takes effect within that time. With several API instances, a change made on one
/// reaches the others when their cache entry expires.
/// </summary>
public sealed class SessionStore(NpgsqlDataSource db, IMemoryCache cache)
{
    public const string SessionClaim = "sid";
    public static readonly TimeSpan CacheFor = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan TouchEvery = TimeSpan.FromMinutes(5);

    public async Task<Guid> CreateAsync(long userId, RequestMeta meta)
    {
        var id = Guid.NewGuid();
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO user_sessions (id, user_id, client_ip, user_agent) VALUES (@id, @userId, @ip::inet, @ua)
            """, new { id, userId, ip = meta.Ip, ua = Truncate(meta.UserAgent, 500) });
        return id;
    }

    public async Task<SessionState?> GetAsync(Guid id)
    {
        if (cache.TryGetValue(Key(id), out SessionState? hit)) return hit;
        await using var conn = await db.OpenConnectionAsync();
        var state = await conn.QuerySingleOrDefaultAsync<SessionState>("""
            SELECT u.id AS UserId, u.username AS Username, u.kind AS Kind, u.provider AS Provider, u.is_admin AS IsAdmin,
                   (s.revoked_at IS NULL AND u.suspended_at IS NULL) AS Valid, s.last_seen_at AS LastSeenAt
            FROM user_sessions s JOIN users u ON u.id = s.user_id
            WHERE s.id = @id
            """, new { id });
        if (state is { Valid: true } && DateTime.UtcNow - DateTime.SpecifyKind(state.LastSeenAt, DateTimeKind.Utc) > TouchEvery)
            await conn.ExecuteAsync("UPDATE user_sessions SET last_seen_at = now() WHERE id = @id", new { id });
        cache.Set(Key(id), state, CacheFor);
        return state;
    }

    public async Task<IReadOnlyList<SessionDto>> ListAsync(long userId, Guid? current)
    {
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<(Guid Id, DateTime CreatedAt, DateTime LastSeenAt, string? Ip, string? Ua)>("""
            SELECT id, created_at, last_seen_at, host(client_ip), user_agent FROM user_sessions
            WHERE user_id = @userId AND revoked_at IS NULL
            ORDER BY last_seen_at DESC
            """, new { userId });
        return rows.Select(r => new SessionDto(r.Id, r.CreatedAt, r.LastSeenAt, r.Ip, r.Ua, r.Id == current)).ToList();
    }

    /// <summary>Revokes one of the user's sessions; false when there is no such live session.</summary>
    public async Task<bool> RevokeAsync(long userId, Guid id)
    {
        await using var conn = await db.OpenConnectionAsync();
        var n = await conn.ExecuteAsync(
            "UPDATE user_sessions SET revoked_at = now() WHERE id = @id AND user_id = @userId AND revoked_at IS NULL", new { id, userId });
        cache.Remove(Key(id));
        return n > 0;
    }

    /// <summary>Revokes all of the user's sessions but <paramref name="keep"/>.</summary>
    public async Task RevokeAllAsync(long userId, Guid? keep = null)
    {
        await using var conn = await db.OpenConnectionAsync();
        var ids = await conn.QueryAsync<Guid>("""
            UPDATE user_sessions SET revoked_at = now()
            WHERE user_id = @userId AND revoked_at IS NULL AND id IS DISTINCT FROM @keep
            RETURNING id
            """, new { userId, keep });
        foreach (var id in ids) cache.Remove(Key(id));
    }

    /// <summary>Drops cached state for the user's sessions (after a role change or suspension).</summary>
    public async Task ForgetUserAsync(long userId)
    {
        await using var conn = await db.OpenConnectionAsync();
        foreach (var id in await conn.QueryAsync<Guid>("SELECT id FROM user_sessions WHERE user_id = @userId AND revoked_at IS NULL", new { userId }))
            cache.Remove(Key(id));
    }

    public static Guid? CurrentId(ClaimsPrincipal user) =>
        Guid.TryParse(user.FindFirstValue(SessionClaim), out var id) ? id : null;

    /// <summary>
    /// Cookie validation: no session, a revoked one, or a suspended user signs the cookie out; a
    /// changed role or username is written into the cookie.
    /// </summary>
    public static async Task ValidateAsync(CookieValidatePrincipalContext ctx)
    {
        var store = ctx.HttpContext.RequestServices.GetRequiredService<SessionStore>();
        var principal = ctx.Principal;
        var id = principal is null ? null : CurrentId(principal);
        var state = id is { } sid ? await store.GetAsync(sid) : null;
        if (principal is null || state is not { Valid: true } || state.UserId.ToString() != principal.FindFirstValue(ClaimTypes.NameIdentifier))
        {
            ctx.RejectPrincipal();
            await ctx.HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return;
        }
        if (state.IsAdmin != principal.IsAdmin() || state.Username != principal.Identity?.Name)
        {
            ctx.ReplacePrincipal(Principal(state.UserId, state.Username, state.Kind, state.Provider, state.IsAdmin, id!.Value));
            ctx.ShouldRenew = true;
        }
    }

    public static ClaimsPrincipal Principal(long userId, string username, string kind, string? provider, bool isAdmin, Guid sessionId)
    {
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, userId.ToString()),
            new(ClaimTypes.Name, username),
            new(CurrentUser.KindClaim, kind),
            new(SessionClaim, sessionId.ToString()),
        };
        if (provider is not null) claims.Add(new Claim(CurrentUser.ProviderClaim, provider));
        if (isAdmin) claims.Add(new Claim(ClaimTypes.Role, CurrentUser.AdminRole));
        return new ClaimsPrincipal(new ClaimsIdentity(claims, CookieAuthenticationDefaults.AuthenticationScheme));
    }

    private static string Key(Guid id) => $"session:{id}";

    private static string? Truncate(string? s, int max) => s is null || s.Length <= max ? s : s[..max];
}

/// <param name="Provider">For "sns" sign-ins: the provider key.</param>
public sealed record LoginEventDto(
    long Id, DateTime At, string? Ip, string? UserAgent, string Method, string Result, string? CountryCode, string? City,
    string? Provider = null);

public sealed record SeenDto(long Count, DateTime? FirstSeen);

/// <summary>One sign-in in full: request headers, GeoIP at the time, the browser's fingerprint signals.</summary>
public sealed record LoginDetailDto(
    long Id, DateTime At, string? Ip, string? UserAgent, string Method, string Result, string? AcceptLanguage,
    System.Text.Json.JsonElement? ClientHints, Http.GeoDto? Geo, System.Text.Json.JsonElement? Fingerprint, string? FingerprintHash,
    Guid? SessionId, bool SessionLive, SeenDto SameFingerprint, SeenDto SameIp, IReadOnlyList<string>? OtherAccounts);

/// <summary>Sign-in attempts, for the user's own history and the admin.</summary>
public sealed class LoginEvents(NpgsqlDataSource db, Http.GeoIp geo)
{
    private static readonly System.Text.Json.JsonSerializerOptions Json = new(System.Text.Json.JsonSerializerDefaults.Web);

    public async Task AddAsync(long? userId, string? username, string method, string result, RequestMeta meta,
        System.Text.Json.JsonElement? client = null, Guid? sessionId = null, string? provider = null)
    {
        var signals = Fingerprint.Sanitize(client);
        var place = geo.Lookup(meta.Ip);
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO login_events (user_id, username, method, result, client_ip, user_agent, accept_language, client_hints,
                                      geo, fingerprint, fingerprint_hash, session_id, provider)
            VALUES (@userId, @username, @method, @result, @ip::inet, @ua, @acceptLanguage, @hints::jsonb,
                    @geo::jsonb, @fingerprint::jsonb, @hash, @sessionId, @provider)
            """, new
            {
                userId, username = username is { Length: > 64 } ? username[..64] : username, method, result,
                ip = meta.Ip, ua = Cut(meta.UserAgent, 500), acceptLanguage = Cut(meta.AcceptLanguage, 200),
                hints = meta.ClientHintsJson,
                geo = place is null ? null : System.Text.Json.JsonSerializer.Serialize(place, Json),
                fingerprint = signals?.ToJsonString(), hash = signals is null ? null : Fingerprint.Hash(signals), sessionId, provider,
            });
    }

    public async Task<(IReadOnlyList<LoginEventDto> Items, long Total)> ListAsync(long userId, int offset, int limit)
    {
        await using var conn = await db.OpenConnectionAsync();
        var items = await conn.QueryAsync<LoginEventDto>("""
            SELECT id AS Id, at AS At, host(client_ip) AS Ip, user_agent AS UserAgent, method AS Method, result AS Result,
                   geo->>'countryCode' AS CountryCode, geo->>'city' AS City, provider AS Provider
            FROM login_events WHERE user_id = @userId ORDER BY at DESC, id DESC OFFSET @offset LIMIT @limit
            """, new { userId, offset, limit });
        var total = await conn.ExecuteScalarAsync<long>("SELECT count(*) FROM login_events WHERE user_id = @userId", new { userId });
        return (items.AsList(), total);
    }

    /// <summary>One of <paramref name="userId"/>'s sign-ins; <paramref name="forAdmin"/> adds the other accounts seen with the same browser.</summary>
    public async Task<LoginDetailDto?> GetAsync(long userId, long id, bool forAdmin)
    {
        await using var conn = await db.OpenConnectionAsync();
        var row = await conn.QuerySingleOrDefaultAsync<(long Id, DateTime At, string? Ip, string? Ua, string Method, string Result,
            string? AcceptLanguage, string? Hints, string? Geo, string? Fingerprint, string? Hash, Guid? SessionId, bool SessionLive)>("""
            SELECT l.id, l.at, host(l.client_ip), l.user_agent, l.method, l.result, l.accept_language, l.client_hints::text,
                   l.geo::text, l.fingerprint::text, l.fingerprint_hash, l.session_id,
                   EXISTS (SELECT 1 FROM user_sessions s WHERE s.id = l.session_id AND s.revoked_at IS NULL)
            FROM login_events l WHERE l.id = @id AND l.user_id = @userId
            """, new { id, userId });
        if (row == default) return null;

        var sameFp = row.Hash is null ? new SeenDto(0, null) : await conn.QuerySingleAsync<SeenDto>("""
            SELECT count(*) AS Count, min(at) AS FirstSeen FROM login_events WHERE user_id = @userId AND fingerprint_hash = @hash
            """, new { userId, hash = row.Hash });
        var sameIp = row.Ip is null ? new SeenDto(0, null) : await conn.QuerySingleAsync<SeenDto>("""
            SELECT count(*) AS Count, min(at) AS FirstSeen FROM login_events WHERE user_id = @userId AND client_ip = @ip::inet
            """, new { userId, ip = row.Ip });
        IReadOnlyList<string>? others = null;
        if (forAdmin && row.Hash is not null)
            others = (await conn.QueryAsync<string>("""
                SELECT DISTINCT u.username FROM login_events l JOIN users u ON u.id = l.user_id
                WHERE l.fingerprint_hash = @hash AND l.user_id <> @userId ORDER BY 1 LIMIT 20
                """, new { hash = row.Hash, userId })).AsList();

        return new LoginDetailDto(row.Id, row.At, row.Ip, row.Ua, row.Method, row.Result, row.AcceptLanguage, Element(row.Hints),
            row.Geo is null ? null : System.Text.Json.JsonSerializer.Deserialize<Http.GeoDto>(row.Geo, Json), Element(row.Fingerprint),
            row.Hash, row.SessionId, row.SessionLive, sameFp, sameIp, others);
    }

    private static System.Text.Json.JsonElement? Element(string? json) =>
        json is null ? null : System.Text.Json.JsonDocument.Parse(json).RootElement.Clone();

    private static string? Cut(string? s, int max) => s is null || s.Length <= max ? s : s[..max];
}
