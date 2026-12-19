using System.Security.Claims;
using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Bytelog.Api.Entries;
using Bytelog.Api.LinkPreviews;
using Dapper;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Net.Http.Headers;
using Npgsql;

namespace Bytelog.Api.Docs;

/// <summary>A post's thumbnail as lists show it. <see cref="Video"/>: a video's poster (lists mark it with a play button).</summary>
/// <param name="Shape">The post's shape: "text", or "image"/"video" for a photo or video post.</param>
/// <param name="Images">Images the post shows.</param>
public sealed record ThumbnailDto(string Url, int Width, int Height, string Alt, bool Video = false, string Shape = "text", int Images = 0);

/// <summary>
/// Thumbnails of document posts (lists, cards, Open Graph): the image the document picks
/// (<see cref="DocText.ThumbnailBlock"/>), or a video's poster, re-encoded here without metadata at
/// list size (<see cref="ListSide"/> on the long side) and at <see cref="LargeWidth"/> for link previews.
/// Kept in step with the post on every save, and made for older posts at startup.
/// Protected and text posts never have one.
/// </summary>
public sealed class EntryThumbnails(NpgsqlDataSource db, Files.FileStorage storage, ILogger<EntryThumbnails> log)
{
    public const int ListSide = 800;
    public const int LargeWidth = 1200;
    public const int LargeHeight = 1200;

    public static string Url(string publicId, int version, bool large = false) =>
        $"/api/entries/{publicId}/thumbnail?v={version}{(large ? "&size=large" : "")}";

    public static ThumbnailDto? Dto(EntryRow e) =>
        e.ThumbVersion is { } v && e.ThumbWidth is { } w && e.ThumbHeight is { } h && e.Ciphertext is null && e.Format == BodyFormats.Doc
            ? new ThumbnailDto(Url(e.PublicId, v), w, h, e.ThumbAlt ?? "", e.ThumbVideo ?? false, e.ThumbShape ?? "text", e.ThumbImages ?? 0)
            : null;

    /// <summary>The image a document's thumbnail is made from: an uploaded file or a link-preview image (an embed's poster).</summary>
    internal sealed record Pick(string BlockId, string Source, bool Video, string Alt, Guid? FileId, Guid? PreviewId);

    internal static Pick? PickOf(System.Text.Json.Nodes.JsonObject doc)
    {
        if (DocText.ThumbnailBlock(doc) is not { } b) return null;
        var id = b["id"]!.GetValue<string>();
        if (b["type"]!.GetValue<string>() == "image")
        {
            var file = Guid.Parse(b["file"]!["id"]!.GetValue<string>());
            return new Pick(id, $"file:{file}", false, b["alt"]?.GetValue<string>() ?? "", file, null);
        }
        var poster = b["poster"]!;
        var caption = b["caption"] is System.Text.Json.Nodes.JsonArray cap ? DocText.InlineText(cap).Trim() : "";
        if (poster["file"]?["id"]?.GetValue<string>() is { } pf)
            return new Pick(id, $"file:{pf}", true, caption, Guid.Parse(pf), null);
        var preview = Guid.Parse(poster["preview"]!["id"]!.GetValue<string>());
        return new Pick(id, $"preview:{preview}", true, caption, null, preview);
    }

    /// <summary>Brings one post's thumbnail in step with its current content. Never throws for bad images: they just give none.</summary>
    public async Task RefreshAsync(long entryId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenConnectionAsync(ct);
        var e = await conn.QuerySingleOrDefaultAsync<(string Format, string Body, bool Protected, bool Gone, int Revision, bool IsReply)>("""
            SELECT format, body, ciphertext IS NOT NULL, deleted_at IS NOT NULL, revision, parent_id IS NOT NULL OR kind <> 'post'
            FROM entries WHERE id = @entryId
            """, new { entryId });
        Pick? pick = null;
        string shape = "text";
        var images = 0;
        if (e != default && e.Format == BodyFormats.Doc && !e.Protected && !e.Gone && !e.IsReply
            && DocRules.TryValidate(e.Body, out var doc, out _))
        {
            pick = PickOf(doc.Root);
            shape = doc.Shape;
            images = DocText.Blocks(doc.Root).Count(b => b["type"]?.GetValue<string>() == "image");
        }
        if (pick is null)
        {
            await conn.ExecuteAsync("DELETE FROM entry_thumbnails WHERE entry_id = @entryId", new { entryId });
            return;
        }

        var current = await conn.QuerySingleOrDefaultAsync<(string Source, int Version)?>(
            "SELECT source, version FROM entry_thumbnails WHERE entry_id = @entryId", new { entryId });
        if (current is { } c && c.Source == pick.Source)
        {
            // Same picture: only what is said about it may have changed.
            await conn.ExecuteAsync("""
                UPDATE entry_thumbnails SET block_id = @BlockId, video = @Video, alt = @Alt, shape = @shape, images = @images
                WHERE entry_id = @entryId
                """, new { entryId, pick.BlockId, pick.Video, pick.Alt, shape, images });
            return;
        }

        var bytes = await ReadAsync(conn, pick, ct);
        var (small, large) = bytes is null ? (null, null) : await Files.ImageWork.RunAsync(
            () => (Thumbnail.Make(bytes, ListSide, ListSide), Thumbnail.Make(bytes, LargeWidth, LargeHeight)), ct);
        if (small is null || large is null)
        {
            log.LogInformation("No thumbnail for entry {EntryId}: its image could not be read", entryId);
            await conn.ExecuteAsync("DELETE FROM entry_thumbnails WHERE entry_id = @entryId", new { entryId });
            return;
        }
        // The version only grows, so a cached URL never shows another picture.
        var version = Math.Max(e.Revision, (current?.Version ?? 0) + 1);
        await conn.ExecuteAsync("""
            INSERT INTO entry_thumbnails (entry_id, source, block_id, video, shape, images, alt, version, content_type, width, height, data,
                                          large_width, large_height, large_data)
            VALUES (@entryId, @Source, @BlockId, @Video, @shape, @images, @Alt, @version, @type, @sw, @sh, @sd, @lw, @lh, @ld)
            ON CONFLICT (entry_id) DO UPDATE SET source = excluded.source, block_id = excluded.block_id, video = excluded.video,
                shape = excluded.shape, images = excluded.images,
                alt = excluded.alt, version = excluded.version, content_type = excluded.content_type, width = excluded.width,
                height = excluded.height, data = excluded.data, large_width = excluded.large_width, large_height = excluded.large_height,
                large_data = excluded.large_data, updated_at = now()
            """, new
            {
                entryId, pick.Source, pick.BlockId, pick.Video, shape, images, pick.Alt, version, type = small.ContentType,
                sw = small.Width, sh = small.Height, sd = small.Data, lw = large.Width, lh = large.Height, ld = large.Data,
            });
    }

    public async Task RefreshAsync(string publicId, CancellationToken ct = default)
    {
        await using var conn = await db.OpenConnectionAsync(ct);
        if (await conn.ExecuteScalarAsync<long?>("SELECT id FROM entries WHERE public_id = @publicId", new { publicId }) is { } id)
            await RefreshAsync(id, ct);
    }

    private async Task<byte[]?> ReadAsync(NpgsqlConnection conn, Pick pick, CancellationToken ct)
    {
        if (pick.PreviewId is { } pid)
            return await conn.ExecuteScalarAsync<byte[]?>("SELECT data FROM link_preview_images WHERE id = @pid", new { pid });
        // Only unencrypted uploads: the server cannot see a protected post's images.
        var encrypted = await conn.ExecuteScalarAsync<bool?>("SELECT encrypted FROM files WHERE id = @id", new { id = pick.FileId });
        if (encrypted is not false) return null;
        await using var stream = storage.OpenRead(pick.FileId!.Value);
        if (stream is null) return null;
        using var buffer = new MemoryStream();
        await stream.CopyToAsync(buffer, ct);
        return buffer.ToArray();
    }

    /// <summary>Document posts whose thumbnail is missing or older than their content (posts from before thumbnails).</summary>
    public async Task<IReadOnlyList<long>> StaleAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        return (await conn.QueryAsync<long>("""
            SELECT e.id FROM entries e LEFT JOIN entry_thumbnails t ON t.entry_id = e.id
            WHERE e.format = 'doc' AND e.parent_id IS NULL AND e.kind = 'post' AND e.deleted_at IS NULL AND e.ciphertext IS NULL
              AND (t.entry_id IS NULL OR t.version < e.revision AND t.updated_at < e.updated_at)
            ORDER BY e.id
            """)).AsList();
    }

    public sealed record Stored(string ContentType, byte[] Data, int Version);

    public async Task<(long EntryId, Stored Image)?> GetAsync(string publicId, bool large)
    {
        await using var conn = await db.OpenConnectionAsync();
        var row = await conn.QuerySingleOrDefaultAsync<(long Id, string ContentType, byte[] Data, int Version)>($"""
            SELECT e.id, t.content_type, {(large ? "t.large_data" : "t.data")}, t.version
            FROM entries e JOIN entry_thumbnails t ON t.entry_id = e.id
            WHERE e.public_id = @publicId AND e.deleted_at IS NULL AND e.ciphertext IS NULL
            """, new { publicId });
        return row == default ? null : (row.Id, new Stored(row.ContentType, row.Data, row.Version));
    }
}

/// <summary>Makes thumbnails for document posts that have none yet (older posts), once at startup.</summary>
public sealed class EntryThumbnailBackfill(EntryThumbnails thumbs, ILogger<EntryThumbnailBackfill> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await Task.Delay(TimeSpan.FromSeconds(2), stoppingToken);
            foreach (var id in await thumbs.StaleAsync())
            {
                if (stoppingToken.IsCancellationRequested) return;
                await thumbs.RefreshAsync(id, stoppingToken);
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception e)
        {
            log.LogWarning(e, "Thumbnail backfill stopped");
        }
    }
}

public static class EntryThumbnailEndpoints
{
    public static void AddEntryThumbnails(this IServiceCollection services)
    {
        services.AddSingleton<EntryThumbnails>();
        services.AddHostedService<EntryThumbnailBackfill>();
    }

    /// <summary>
    /// GET /api/entries/{id}/thumbnail?v=&amp;size=large: whoever may see the post sees its thumbnail.
    /// Versioned URLs of listed posts cache for a year; others stay private to the browser.
    /// </summary>
    public static void MapEntryThumbnails(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/entries/{id}/thumbnail", async Task<Results<FileContentHttpResult, NotFound>> (
            string id, string? size, HttpContext ctx, EntryThumbnails thumbs, EntryRepository entries, ClaimsPrincipal user) =>
        {
            if (!PublicId.IsValid(id)) return TypedResults.NotFound();
            var found = await thumbs.GetAsync(id, size == "large");
            if (found is not { } f) return TypedResults.NotFound();
            var access = (await entries.GetChainAccessAsync([f.EntryId], user.Id())).GetValueOrDefault(f.EntryId, ChainAccess.Missing);
            if (access.PrivateBlocked) return TypedResults.NotFound();
            var anonymous = (await entries.GetChainAccessAsync([f.EntryId], null)).GetValueOrDefault(f.EntryId, ChainAccess.Missing);

            var h = ctx.Response.Headers;
            h[HeaderNames.ContentSecurityPolicy] = "default-src 'none'; sandbox";
            h[HeaderNames.CacheControl] = anonymous.PrivateBlocked ? "private, max-age=3600" : "public, max-age=31536000, immutable";
            h[HeaderNames.ETag] = $"\"t{f.Image.Version}{(size == "large" ? "l" : "")}\"";
            return TypedResults.File(f.Image.Data, f.Image.ContentType);
        }).WithTags("Entries");
    }
}
