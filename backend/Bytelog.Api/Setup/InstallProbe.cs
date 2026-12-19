using Dapper;
using Npgsql;

namespace Bytelog.Api.Setup;

/// <summary>What a database holds, as far as installing goes.</summary>
public enum DatabaseContents
{
    /// <summary>No tables at all.</summary>
    Empty,
    /// <summary>bytelog's tables, but no account yet (an install that stopped half way): reused.</summary>
    SchemaOnly,
    /// <summary>Other tables, or bytelog's with data: never touched.</summary>
    NotEmpty,
    /// <summary>bytelog with an admin: installed.</summary>
    Installed,
}

/// <summary>Where the server stands. Decided again for every setup request; nothing here is cached.</summary>
public enum InstallState
{
    /// <summary>No database configured (connection string or database.json).</summary>
    NoDatabase,
    /// <summary>A database is configured and reachable, but has no admin.</summary>
    NotInstalled,
    /// <summary>A database with an admin: the site is installed and the wizard does not exist.</summary>
    Installed,
    /// <summary>A database is configured but could not be asked.</summary>
    Unreachable,
}

/// <summary>
/// Is this server installed? It is when its database (configuration, else storage/config/database.json)
/// is reachable and has an admin. Every answer is read fresh: the file again, the database again.
/// </summary>
public sealed class InstallProbe(IConfiguration config, IHostEnvironment env)
{
    /// <summary>The connection string the app would use: configuration first, then the wizard's file.</summary>
    public string? ConnectionString() =>
        ConfiguredConnectionString(config) ?? DatabaseConfigFile.Read(DatabaseConfigFile.PathOf(config, env));

    /// <summary>Set outside the wizard (appsettings, environment): then the wizard never asks for a database.</summary>
    public static string? ConfiguredConnectionString(IConfiguration config) =>
        config.GetConnectionString("Bytelog") is { Length: > 0 } cs ? cs : null;

    public async Task<InstallState> StateAsync(CancellationToken ct = default)
    {
        var cs = ConnectionString();
        if (cs is null) return InstallState.NoDatabase;
        try
        {
            await using var conn = new NpgsqlConnection(WithTimeout(cs, 5));
            await conn.OpenAsync(ct);
            return await InspectAsync(conn, null) == DatabaseContents.Installed ? InstallState.Installed : InstallState.NotInstalled;
        }
        catch (Exception e) when (e is NpgsqlException or TimeoutException or InvalidOperationException or ArgumentException
                                      or System.Net.Sockets.SocketException)
        {
            return InstallState.Unreachable;
        }
    }

    /// <summary>What the database holds. Only the public schema counts.</summary>
    public static async Task<DatabaseContents> InspectAsync(NpgsqlConnection conn, NpgsqlTransaction? tx)
    {
        var tables = (await conn.QueryAsync<string>("""
            SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
            """, transaction: tx)).ToHashSet(StringComparer.Ordinal);
        if (tables.Count == 0) return DatabaseContents.Empty;
        if (!tables.Contains("schema_migrations") || !tables.Contains("users")) return DatabaseContents.NotEmpty;
        if (await conn.ExecuteScalarAsync<bool>("SELECT EXISTS (SELECT 1 FROM users WHERE is_admin)", transaction: tx))
            return DatabaseContents.Installed;
        return await conn.ExecuteScalarAsync<bool>("SELECT EXISTS (SELECT 1 FROM users)", transaction: tx)
            ? DatabaseContents.NotEmpty
            : DatabaseContents.SchemaOnly;
    }

    /// <summary>Drops what a stopped install left (only for <see cref="DatabaseContents.SchemaOnly"/>), so a restore starts empty.</summary>
    public static async Task DropLeftoversAsync(NpgsqlConnection conn, NpgsqlTransaction tx)
    {
        var tables = (await conn.QueryAsync<string>("""
            SELECT format('%I', c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
            """, transaction: tx)).ToList();
        if (tables.Count > 0) await conn.ExecuteAsync($"DROP TABLE {string.Join(", ", tables.Select(t => "public." + t))} CASCADE", transaction: tx);
        var sequences = (await conn.QueryAsync<string>("""
            SELECT format('%I', c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind = 'S'
            """, transaction: tx)).ToList();
        if (sequences.Count > 0) await conn.ExecuteAsync($"DROP SEQUENCE {string.Join(", ", sequences.Select(t => "public." + t))} CASCADE", transaction: tx);
    }

    internal static string WithTimeout(string cs, int seconds) =>
        new NpgsqlConnectionStringBuilder(cs) { Timeout = seconds, CommandTimeout = Math.Max(seconds, 15) }.ConnectionString;
}
