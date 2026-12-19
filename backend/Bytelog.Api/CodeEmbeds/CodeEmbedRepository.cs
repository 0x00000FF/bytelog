using Dapper;
using Npgsql;

namespace Bytelog.Api.CodeEmbeds;

public sealed record CachedCode(string Code, int TotalLines, DateTime FetchedAt);

public sealed class CodeEmbedRepository(NpgsqlDataSource db)
{
    /// <summary>Rows older than this are dropped whenever a file is stored.</summary>
    private static readonly TimeSpan KeepFor = TimeSpan.FromDays(7);

    public async Task<CachedCode?> GetAsync(string host, string repo, string commit, string path)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<CachedCode>("""
            SELECT code AS "Code", total_lines AS "TotalLines", fetched_at AS "FetchedAt" FROM code_embeds
            WHERE host = @host AND repo = @repo AND commit_sha = @commit AND path = @path
            """, new { host, repo, commit, path });
    }

    public async Task SaveAsync(string host, string repo, string commit, string path, string code, int totalLines)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO code_embeds (host, repo, commit_sha, path, code, total_lines)
            VALUES (@host, @repo, @commit, @path, @code, @totalLines)
            ON CONFLICT (host, repo, commit_sha, path) DO UPDATE
                SET code = EXCLUDED.code, total_lines = EXCLUDED.total_lines, fetched_at = now();
            DELETE FROM code_embeds WHERE fetched_at < now() - @keep;
            """, new { host, repo, commit, path, code, totalLines, keep = KeepFor });
    }
}
