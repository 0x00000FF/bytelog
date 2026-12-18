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
        var scripts = LoadScripts();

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

    private static List<(string Version, string Sql)> LoadScripts()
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
