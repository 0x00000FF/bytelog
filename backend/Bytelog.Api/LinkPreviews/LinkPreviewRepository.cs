using System.Security.Cryptography;
using Dapper;
using Npgsql;

namespace Bytelog.Api.LinkPreviews;

public sealed record LinkImageDto(Guid Id, int Width, int Height);

public sealed record LinkPreviewDto(
    string Url, string? Title, string? Description, string? SiteName, LinkImageDto? Image, DateTime FetchedAt);

public sealed class LinkPreviewRepository(NpgsqlDataSource db)
{
    private sealed class Row
    {
        public string Url { get; init; } = "";
        public string? Title { get; init; }
        public string? Description { get; init; }
        public string? SiteName { get; init; }
        public Guid? ImageId { get; init; }
        public int? ImageWidth { get; init; }
        public int? ImageHeight { get; init; }
        public DateTime FetchedAt { get; init; }

        public LinkPreviewDto ToDto() => new(Url, Title, Description, SiteName,
            ImageId is { } id ? new LinkImageDto(id, ImageWidth ?? 0, ImageHeight ?? 0) : null,
            DateTime.SpecifyKind(FetchedAt, DateTimeKind.Utc));
    }

    public sealed record StoredImage(string ContentType, byte[] Data, byte[] Sha256);

    private const string Select = """
        SELECT p.url, p.title, p.description, p.site_name, p.image_id,
               i.width AS image_width, i.height AS image_height, p.fetched_at
        """;

    public async Task<LinkPreviewDto?> GetAsync(string url)
    {
        await using var conn = await db.OpenConnectionAsync();
        var row = await conn.QuerySingleOrDefaultAsync<Row>(Select + """

            FROM link_previews p LEFT JOIN link_preview_images i ON i.id = p.image_id
            WHERE p.url = @url
            """, new { url });
        return row?.ToDto();
    }

    public async Task<LinkPreviewDto> SaveAsync(string url, PageMeta meta, Guid? imageId)
    {
        await using var conn = await db.OpenConnectionAsync();
        var row = await conn.QuerySingleAsync<Row>("""
            WITH p AS (
                INSERT INTO link_previews (url, title, description, site_name, image_id, fetched_at)
                VALUES (@url, @Title, @Description, @SiteName, @imageId, now())
                ON CONFLICT (url) DO UPDATE SET title = EXCLUDED.title, description = EXCLUDED.description,
                    site_name = EXCLUDED.site_name, image_id = EXCLUDED.image_id, fetched_at = EXCLUDED.fetched_at
                RETURNING *
            )
            """ + Select + """

            FROM p LEFT JOIN link_preview_images i ON i.id = p.image_id
            """, new { url, meta.Title, meta.Description, meta.SiteName, imageId });
        return row.ToDto();
    }

    /// <summary>Stores a thumbnail, or finds the identical one stored before; its id either way.</summary>
    public async Task<Guid> SaveImageAsync(ThumbnailImage image)
    {
        var sha256 = SHA256.HashData(image.Data);
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<Guid>("""
            INSERT INTO link_preview_images (id, sha256, content_type, width, height, data)
            VALUES (@id, @sha256, @ContentType, @Width, @Height, @Data)
            ON CONFLICT (sha256) DO UPDATE SET sha256 = EXCLUDED.sha256
            RETURNING id
            """, new { id = Guid.CreateVersion7(), sha256, image.ContentType, image.Width, image.Height, image.Data });
    }

    public async Task<StoredImage?> GetImageAsync(Guid id)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<StoredImage>(
            """SELECT content_type AS "ContentType", data AS "Data", sha256 AS "Sha256" FROM link_preview_images WHERE id = @id""", new { id });
    }

    /// <summary>
    /// Which of these link-preview image ids exist (thumbnails of link cards and video posters),
    /// for checking documents that refer to them.
    /// </summary>
    public async Task<IReadOnlySet<Guid>> ExistingImageIdsAsync(IReadOnlyCollection<Guid> ids)
    {
        var arr = ids.Distinct().ToArray();
        if (arr.Length == 0) return new HashSet<Guid>();
        await using var conn = await db.OpenConnectionAsync();
        var found = await conn.QueryAsync<Guid>("SELECT id FROM link_preview_images WHERE id = ANY(@arr)", new { arr });
        return found.ToHashSet();
    }

    public sealed record VideoPoster(Guid Id, int Width, int Height, DateTime FetchedAt);

    public async Task<VideoPoster?> GetVideoPosterAsync(string provider, string videoId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<VideoPoster>("""
            SELECT i.id AS "Id", i.width AS "Width", i.height AS "Height", v.fetched_at AS "FetchedAt"
            FROM video_posters v JOIN link_preview_images i ON i.id = v.image_id
            WHERE v.provider = @provider AND v.video_id = @videoId
            """, new { provider, videoId });
    }

    public async Task SaveVideoPosterAsync(string provider, string videoId, Guid imageId)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO video_posters (provider, video_id, image_id) VALUES (@provider, @videoId, @imageId)
            ON CONFLICT (provider, video_id) DO UPDATE SET image_id = EXCLUDED.image_id, fetched_at = now()
            """, new { provider, videoId, imageId });
    }
}
