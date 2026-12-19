using System.Reflection;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Data;

/// <summary>
/// Applies embedded <c>Data/Migrations/NNNN_name.sql</c> scripts in order, each in its own
/// transaction, recording them in <c>schema_migrations</c>. A Postgres advisory lock makes
/// concurrent app instances safe.
/// </summary>
public sealed class DatabaseMigrator(NpgsqlDataSource dataSource, ILogger<DatabaseMigrator> logger)
{
    private const long LockKey = 0x6279_7465_6C6F_67; // "bytelog"

    public async Task MigrateAsync(CancellationToken ct = default)
    {
        var scripts = Scripts;

        await using var conn = await dataSource.OpenConnectionAsync(ct);
        await conn.ExecuteAsync("SELECT pg_advisory_lock(@LockKey)", new { LockKey });
        try
        {
            await conn.ExecuteAsync("""
                CREATE TABLE IF NOT EXISTS schema_migrations (
                    version    text        PRIMARY KEY,
                    applied_at timestamptz NOT NULL DEFAULT now()
                )
                """);
            var applied = (await conn.QueryAsync<string>("SELECT version FROM schema_migrations")).ToHashSet();

            foreach (var (version, sql) in scripts)
            {
                if (applied.Contains(version)) continue;

                await using var tx = await conn.BeginTransactionAsync(ct);
                await conn.ExecuteAsync(sql, transaction: tx);
                await conn.ExecuteAsync("INSERT INTO schema_migrations (version) VALUES (@version)", new { version }, tx);
                await tx.CommitAsync(ct);
                logger.LogInformation("Applied migration {Version}", version);
            }
        }
        finally
        {
            await conn.ExecuteAsync("SELECT pg_advisory_unlock(@LockKey)", new { LockKey });
        }
    }

    /// <summary>The embedded scripts, oldest first. The last one's version is the app's schema version.</summary>
    internal static IReadOnlyList<(string Version, string Sql)> Scripts => _scripts.Value;

    /// <summary>The newest migration the app knows: what a backup records as its schema version.</summary>
    internal static string LatestVersion => Scripts[^1].Version;

    private static readonly Lazy<IReadOnlyList<(string Version, string Sql)>> _scripts = new(LoadScripts);

    /// <summary>
    /// Applies <paramref name="versions"/> (embedded scripts, in order) on an open transaction and records
    /// them, without committing: a restore builds the schema, loads the data and finishes the schema in one
    /// transaction. The caller holds the advisory lock (<see cref="LockAsync"/>).
    /// </summary>
    internal static async Task ApplyAsync(NpgsqlConnection conn, NpgsqlTransaction tx, IEnumerable<string> versions, ILogger log)
    {
        await conn.ExecuteAsync("""
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version    text        PRIMARY KEY,
                applied_at timestamptz NOT NULL DEFAULT now()
            )
            """, transaction: tx);
        var byVersion = Scripts.ToDictionary(s => s.Version, s => s.Sql, StringComparer.Ordinal);
        foreach (var version in versions)
        {
            await conn.ExecuteAsync(byVersion[version], transaction: tx);
            await conn.ExecuteAsync("INSERT INTO schema_migrations (version) VALUES (@version)", new { version }, tx);
            log.LogInformation("Applied migration {Version}", version);
        }
    }

    /// <summary>The migrations' advisory lock, for as long as the transaction lasts.</summary>
    internal static Task LockAsync(NpgsqlConnection conn, NpgsqlTransaction tx) =>
        conn.ExecuteAsync("SELECT pg_advisory_xact_lock(@LockKey)", new { LockKey }, tx);

    private static IReadOnlyList<(string Version, string Sql)> LoadScripts()
    {
        var asm = Assembly.GetExecutingAssembly();
        const string prefix = "Bytelog.Api.Data.Migrations.";
        return asm.GetManifestResourceNames()
            .Where(n => n.StartsWith(prefix, StringComparison.Ordinal) && n.EndsWith(".sql", StringComparison.Ordinal))
            .Order(StringComparer.Ordinal)
            .Select(n =>
            {
                using var stream = asm.GetManifestResourceStream(n)!;
                using var reader = new StreamReader(stream);
                return (n[prefix.Length..^".sql".Length], reader.ReadToEnd());
            })
            .ToList();
    }
}
