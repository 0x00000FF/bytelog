using System.Text.Json;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Admin;

/// <summary>An install, backup or restore, as the admin's record shows it.</summary>
/// <param name="User">Who did it (null: the setup wizard, or an account since removed).</param>
/// <param name="Details">What the action recorded (sizes, options, where a restored site came from).</param>
public sealed record AdminEventDto(long Id, DateTime At, string Action, string? User, string? Ip, string? UserAgent, JsonElement Details);

/// <summary>admin_events: what was done to the whole site.</summary>
public sealed class AdminEvents(NpgsqlDataSource db)
{
    public const string Install = "install";
    public const string Backup = "backup";
    public const string Restore = "restore";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public async Task AddAsync(string action, long? userId, Http.RequestMeta meta, object details)
    {
        await using var conn = await db.OpenConnectionAsync();
        await AddAsync(conn, null, action, userId, meta, details);
    }

    /// <summary>On a connection of the caller's (a restore writes it in the same transaction as the data).</summary>
    public static Task AddAsync(NpgsqlConnection conn, NpgsqlTransaction? tx, string action, long? userId, Http.RequestMeta meta, object details) =>
        conn.ExecuteAsync("""
            INSERT INTO admin_events (action, user_id, client_ip, user_agent, details)
            VALUES (@action, @userId, @ip::inet, @ua, @details::jsonb)
            """, new { action, userId, ip = meta.Ip, ua = meta.UserAgent, details = JsonSerializer.Serialize(details, Json) }, tx);

    public async Task<IReadOnlyList<AdminEventDto>> ListAsync(int limit)
    {
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<(long Id, DateTime At, string Action, string? User, string? Ip, string? UserAgent, string Details)>("""
            SELECT a.id, a.at, a.action, u.username, host(a.client_ip), a.user_agent, a.details::text
            FROM admin_events a LEFT JOIN users u ON u.id = a.user_id
            ORDER BY a.at DESC, a.id DESC
            LIMIT @limit
            """, new { limit });
        return [.. rows.Select(r => new AdminEventDto(r.Id, r.At, r.Action, r.User, r.Ip, r.UserAgent, JsonDocument.Parse(r.Details).RootElement.Clone()))];
    }
}
