using Dapper;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Bytelog.Api.Maintenance;

/// <param name="Count">Files, where counting them means something.</param>
public sealed record UsagePart(long Bytes, long? Count = null);

/// <summary>What bytelog keeps on the storage disk.</summary>
public sealed record StorageUsageDto(UsagePart Uploads, UsagePart SiteIcon, UsagePart GeoIp)
{
    public long Total => Uploads.Bytes + SiteIcon.Bytes + GeoIp.Bytes;
}

/// <summary>The database: it may well be on another disk (or server), so it is told apart.</summary>
/// <param name="Host">Where the API reaches it, e.g. "localhost:5432".</param>
/// <param name="Thumbnails">Post thumbnails (entry_thumbnails).</param>
/// <param name="LinkPreviews">Link cards and video posters: their text and thumbnails.</param>
/// <param name="CodeEmbeds">Source files read for code embeds.</param>
public sealed record DatabaseUsageDto(string Name, string Host, long Bytes, long Thumbnails, long LinkPreviews, long CodeEmbeds);

public sealed record StorageDto(DiskInfo Disk, StorageUsageDto Usage, DatabaseUsageDto Database);

/// <summary>
/// GET /api/admin/storage: the disk the uploads are on, what bytelog keeps there, and the database's size.
/// Uploads are summed from their rows (each records its size), never by walking the folder; the small
/// folders (icon, GeoIP) are measured and kept for a minute.
/// </summary>
public static class StorageEndpoints
{
    private static readonly TimeSpan FolderTtl = TimeSpan.FromMinutes(1);

    public static void MapStorageEndpoints(RouteGroupBuilder admin)
    {
        admin.MapGet("/storage", Get);
    }

    private static async Task<IResult> Get(
        NpgsqlDataSource db, Files.FileStorage files, IMemoryCache cache, IConfiguration config, IWebHostEnvironment env,
        IOptions<Http.GeoIpOptions> geo, CancellationToken ct)
    {
        var disk = DiskProbe.Of(files.Root);
        await using var conn = await db.OpenConnectionAsync(ct);
        var uploads = await conn.QuerySingleAsync<(long Count, long Bytes)>(
            "SELECT count(*), coalesce(sum(size_bytes), 0)::bigint FROM files");
        var database = await conn.QuerySingleAsync<(string Name, long Bytes, long Thumbnails, long LinkPreviews, long CodeEmbeds)>("""
            SELECT current_database(), pg_database_size(current_database()),
                   coalesce(pg_total_relation_size(to_regclass('public.entry_thumbnails')), 0),
                   coalesce(pg_total_relation_size(to_regclass('public.link_previews')), 0)
                     + coalesce(pg_total_relation_size(to_regclass('public.link_preview_images')), 0)
                     + coalesce(pg_total_relation_size(to_regclass('public.video_posters')), 0),
                   coalesce(pg_total_relation_size(to_regclass('public.code_embeds')), 0)
            """);
        var icon = Folder(cache, Settings.SiteIconStore.RootOf(config, env));
        var geoIp = FileSet(cache, [Path.Combine(env.ContentRootPath, geo.Value.CityPath), Path.Combine(env.ContentRootPath, geo.Value.AsnPath)]);
        var source = new NpgsqlConnectionStringBuilder(conn.ConnectionString);
        return TypedResults.Ok(new StorageDto(
            disk,
            new StorageUsageDto(new UsagePart(uploads.Bytes, uploads.Count), icon, geoIp),
            new DatabaseUsageDto(database.Name, $"{source.Host}:{source.Port}", database.Bytes, database.Thumbnails, database.LinkPreviews, database.CodeEmbeds)));
    }

    private static UsagePart Folder(IMemoryCache cache, string dir) =>
        cache.GetOrCreate($"storage:dir:{dir}", e =>
        {
            e.AbsoluteExpirationRelativeToNow = FolderTtl;
            if (!Directory.Exists(dir)) return new UsagePart(0, 0);
            long bytes = 0, count = 0;
            foreach (var f in new DirectoryInfo(dir).EnumerateFiles("*", new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true }))
            {
                bytes += f.Length;
                count++;
            }
            return new UsagePart(bytes, count);
        })!;

    private static UsagePart FileSet(IMemoryCache cache, string[] paths) =>
        cache.GetOrCreate($"storage:files:{string.Join('|', paths)}", e =>
        {
            e.AbsoluteExpirationRelativeToNow = FolderTtl;
            var present = paths.Select(p => new FileInfo(p)).Where(f => f.Exists).ToList();
            return new UsagePart(present.Sum(f => f.Length), present.Count);
        })!;
}
