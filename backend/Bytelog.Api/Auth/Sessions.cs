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

public sealed record LoginEventDto(DateTime At, string? Ip, string? UserAgent, string Method, string Result);

/// <summary>Sign-in attempts, for the user's own history and the admin.</summary>
public sealed class LoginEvents(NpgsqlDataSource db)
{
    public async Task AddAsync(long? userId, string? username, string method, string result, RequestMeta meta)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO login_events (user_id, username, method, result, client_ip, user_agent)
            VALUES (@userId, @username, @method, @result, @ip::inet, @ua)
            """, new
            {
                userId, username = username is { Length: > 64 } ? username[..64] : username, method, result,
                ip = meta.Ip, ua = meta.UserAgent is { Length: > 500 } u ? u[..500] : meta.UserAgent,
            });
    }

    public async Task<(IReadOnlyList<LoginEventDto> Items, long Total)> ListAsync(long userId, int offset, int limit)
    {
        await using var conn = await db.OpenConnectionAsync();
        var items = await conn.QueryAsync<LoginEventDto>("""
            SELECT at AS At, host(client_ip) AS Ip, user_agent AS UserAgent, method AS Method, result AS Result
            FROM login_events WHERE user_id = @userId ORDER BY at DESC OFFSET @offset LIMIT @limit
            """, new { userId, offset, limit });
        var total = await conn.ExecuteScalarAsync<long>("SELECT count(*) FROM login_events WHERE user_id = @userId", new { userId });
        return (items.AsList(), total);
    }
}
