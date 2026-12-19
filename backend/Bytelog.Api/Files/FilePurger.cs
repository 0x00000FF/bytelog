using Dapper;
using Npgsql;

namespace Bytelog.Api.Files;

/// <summary>
/// Removes the bytes of files whose rows are gone (queued in <c>file_purges</c> by
/// <c>bytelog_wipe_thread</c>, when a deleted post took them along). The database forgets a file in
/// the transaction that deletes its thread; its bytes go right after, here. Whatever a crash left
/// behind is removed at the next start.
/// </summary>
public sealed class FilePurger(NpgsqlDataSource db, FileStorage storage, ILogger<FilePurger> log)
{
    private readonly SemaphoreSlim _one = new(1, 1);

    public async Task<int> PurgeAsync(CancellationToken ct = default)
    {
        await _one.WaitAsync(ct);
        try
        {
            await using var conn = await db.OpenConnectionAsync(ct);
            var ids = (await conn.QueryAsync<Guid>("SELECT file_id FROM file_purges ORDER BY queued_at")).AsList();
            var done = 0;
            foreach (var id in ids)
            {
                try
                {
                    storage.Delete(id);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                {
                    log.LogWarning(ex, "Could not remove file {Id}; trying again later", id);
                    continue;
                }
                await conn.ExecuteAsync("DELETE FROM file_purges WHERE file_id = @id", new { id });
                done++;
            }
            return done;
        }
        finally
        {
            _one.Release();
        }
    }
}

/// <summary>Empties the file purge queue when the API starts, and hourly after that.</summary>
public sealed class FilePurgeService(FilePurger purger, ILogger<FilePurgeService> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromHours(1));
        do
        {
            try
            {
                var n = await purger.PurgeAsync(stop);
                if (n > 0) log.LogInformation("Removed {Count} files of deleted threads", n);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                log.LogWarning(ex, "File purge failed");
            }
        } while (await timer.WaitForNextTickAsync(stop));
    }
}
