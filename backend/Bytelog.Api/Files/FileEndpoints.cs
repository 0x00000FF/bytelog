using System.Security.Claims;
using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Bytelog.Api.Entries;
using Bytelog.Api.Text;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Net.Http.Headers;

namespace Bytelog.Api.Files;

public static class FileEndpoints
{
    public const string EncryptedFileName = "encrypted.bin";

    public static void MapFileEndpoints(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/files").WithTags("Files");
        // Multipart without the built-in antiforgery token: CSRF is handled for all of /api by
        // SameSite=Strict cookies plus the required X-Bytelog-Request header (see RequestGuards).
        g.MapPost("/", Upload).RequireAuthorization().DisableAntiforgery().RequireRateLimiting("upload");
        g.MapGet("/{id:guid}", Download);
    }

    /// <summary>
    /// Uploads one file (multipart field "file"). It is owned by the uploader until attached to an entry.
    /// With encrypted=true the bytes are AES-GCM ciphertext made in the browser for a protected entry:
    /// the server stores them without a name or type, both of which live inside the entry's ciphertext.
    /// </summary>
    private static async Task<Results<Created<UploadedFileDto>, ValidationProblem, ProblemHttpResult>> Upload(
        HttpRequest request, bool? encrypted, FileStorage storage, FileRepository files, ClaimsPrincipal user,
        Microsoft.Extensions.Options.IOptions<ImageOptions> imageOptions, CancellationToken ct)
    {
        if (!request.HasFormContentType)
            return TypedResults.Problem("file.missing", statusCode: StatusCodes.Status415UnsupportedMediaType);

        var form = await request.ReadFormAsync(ct);
        var file = form.Files.GetFile("file");
        if (file is null || file.Length == 0)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["file"] = ["file.missing"] });
        if (file.Length > storage.MaxBytes)
            return TypedResults.Problem($"file.too_large|{storage.MaxBytes / (1024 * 1024)}", statusCode: StatusCodes.Status413PayloadTooLarge);

        // Uploads nothing shows yet add up per member: without this, an account could fill the disk.
        if (!user.IsAdmin() && await files.PendingBytesAsync(user.Id()!.Value) + file.Length > storage.MaxPendingBytes)
            return TypedResults.Problem($"file.quota|{storage.MaxPendingBytes / (1024 * 1024)}", statusCode: StatusCodes.Status413PayloadTooLarge);

        var id = Guid.CreateVersion7();
        StoredFile stored;
        try
        {
            await using var stream = file.OpenReadStream();
            stored = await storage.SaveAsync(id, stream, ct);
        }
        catch (FileTooLargeException)
        {
            return TypedResults.Problem($"file.too_large|{storage.MaxBytes / (1024 * 1024)}", statusCode: StatusCodes.Status413PayloadTooLarge);
        }

        var isEncrypted = encrypted == true;
        var name = isEncrypted ? EncryptedFileName : SafeFileName(file.FileName);
        var contentType = isEncrypted ? "application/octet-stream" : ContentSniffer.Sniff(stored.Head);
        ExifSummary? exif = null;
        if (!isEncrypted && contentType.StartsWith("image/", StringComparison.Ordinal))
        {
            // Phone pictures (HEIC/HEIF, JPEG XL) become JPEG, and an AVIF loses its location; the
            // stored file is the result, so its size and SHA-256 are the ones the client records.
            try
            {
                var options = imageOptions.Value;
                byte[]? bytes = null;
                if (ImageConversion.Handles(contentType))
                {
                    bytes = await storage.ReadAllAsync(id, ct);
                    var converted = await ImageWork.RunAsync(() => ImageConversion.Convert(bytes, contentType, options), ct);
                    if (converted is not null)
                    {
                        stored = await storage.ReplaceAsync(id, converted.Bytes, ct);
                        bytes = converted.Bytes;
                        name = WithExtension(name, converted.Extension);
                        contentType = converted.ContentType;
                    }
                }
                if (ContentSniffer.IsInlineSafe(contentType))
                {
                    var picture = bytes ?? await storage.ReadAllAsync(id, ct);
                    exif = await ImageWork.RunAsync(() => ImageConversion.ReadExif(picture, options), ct);
                }
            }
            catch (ImageDecodeException e)
            {
                storage.Delete(id);
                return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["file"] = [e.Code] });
            }
        }

        var row = new FileRow
        {
            Id = id,
            UploaderId = user.Id()!.Value,
            FileName = name,
            ContentType = contentType,
            SizeBytes = stored.Size,
            Sha256 = stored.Sha256,
            Encrypted = isEncrypted,
        };
        await files.InsertAsync(row);

        var url = EntryService.FileUrl(id);
        return TypedResults.Created(url, new UploadedFileDto(id, row.FileName, row.ContentType, row.SizeBytes, row.Encrypted, url,
            Convert.ToHexStringLower(row.Sha256), exif));
    }

    /// <summary>
    /// Serves a file to its uploader, to anyone who can see an entry it is attached to, and to
    /// everyone when it is a profile picture. In a protected thread "can see" takes what reading the
    /// thread takes: being its author or an admin, or the post's access proof (X-Bytelog-Access). The
    /// file is ciphertext either way, but it is handed out on the same terms as the replies.
    /// </summary>
    private static async Task<Results<FileStreamHttpResult, NotFound, ProblemHttpResult>> Download(
        Guid id, HttpContext ctx, FileRepository files, EntryRepository entries, FileStorage storage, ClaimsPrincipal user,
        Bytelog.Api.Users.ProfileRepository profiles, AccessProofLimiter limiter)
    {
        var row = await files.GetAsync(id);
        if (row is null) return TypedResults.NotFound();

        var viewerId = user.Id();
        if (row.UploaderId != viewerId && !await profiles.IsAvatarAsync(id))
        {
            // Admins also see what deleted comments held (to read them before restoring).
            var attached = await files.GetAttachedPostsAsync(id, includeDeletedReplies: user.IsAdmin());
            // Admins read the guestbook's private entries, so their pictures too.
            var access = await entries.GetChainAccessAsync(attached.Select(a => a.EntryId).ToList(), viewerId, viewerIsAdmin: user.IsAdmin());
            var visible = attached.Where(a => !access.GetValueOrDefault(a.EntryId, ChainAccess.Missing).PrivateBlocked).ToList();
            if (visible.Count == 0) return TypedResults.NotFound();
            if (visible.All(a => a.Post.Protected))
            {
                var client = Http.ClientAddress.Key(ctx);
                var proof = AccessProof.FromRequest(ctx.Request);
                if (proof is not null && limiter.IsBlocked(client))
                    return TypedResults.Problem("entry.access_throttled", statusCode: StatusCodes.Status429TooManyRequests);
                var viewer = new Viewer(viewerId, user.IsAdmin());
                if (!visible.Any(a => EntryService.RepliesOpen(a.Post, viewer, proof)))
                {
                    if (proof is { Rejected: true }) limiter.RecordMiss(client);
                    return TypedResults.NotFound();
                }
            }
        }

        var stream = storage.OpenRead(id);
        if (stream is null) return TypedResults.NotFound();

        var headers = ctx.Response.Headers;
        headers[HeaderNames.ContentSecurityPolicy] = "default-src 'none'; img-src 'self'; sandbox";
        headers[HeaderNames.CacheControl] = "private, max-age=3600";
        headers[HeaderNames.Vary] = AccessProof.Header;
        headers[HeaderNames.ETag] = "\"" + Convert.ToHexStringLower(row.Sha256) + "\"";

        var inline = ContentSniffer.IsInlineSafe(row.ContentType);
        var disposition = new ContentDispositionHeaderValue(inline ? "inline" : "attachment");
        disposition.SetHttpFileName(row.FileName);
        headers[HeaderNames.ContentDisposition] = disposition.ToString();

        return TypedResults.Stream(stream, inline ? row.ContentType : "application/octet-stream", enableRangeProcessing: true);
    }

    /// <summary>"IMG_0001.HEIC" → "IMG_0001.jpg".</summary>
    internal static string WithExtension(string name, string extension)
    {
        var stem = Path.GetFileNameWithoutExtension(name);
        if (string.IsNullOrWhiteSpace(stem)) stem = "image";
        var result = stem + extension;
        return result.Length > 200 ? stem[..(200 - extension.Length)] + extension : result;
    }

    private static string SafeFileName(string? raw)
    {
        var name = PlainText.Normalize(Path.GetFileName(raw ?? ""), singleLine: true);
        foreach (var c in Path.GetInvalidFileNameChars()) name = name.Replace(c, '_');
        name = name.Replace('"', '_').Replace('\\', '_').Replace('/', '_');
        if (name.Length > 200) name = name[..200];
        return string.IsNullOrWhiteSpace(name) || name is "." or ".." ? "file" : name;
    }
}

