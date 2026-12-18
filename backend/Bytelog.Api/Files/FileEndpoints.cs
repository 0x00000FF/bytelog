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
    private static async Task<Results<Created<FileDto>, ValidationProblem, ProblemHttpResult>> Upload(
        HttpRequest request, bool? encrypted, FileStorage storage, FileRepository files, ClaimsPrincipal user,
        CancellationToken ct)
    {
        if (!request.HasFormContentType)
            return TypedResults.Problem("Send multipart/form-data with a 'file' field.", statusCode: StatusCodes.Status415UnsupportedMediaType);

        var form = await request.ReadFormAsync(ct);
        var file = form.Files.GetFile("file");
        if (file is null || file.Length == 0)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["file"] = ["A non-empty 'file' is required."] });
        if (file.Length > storage.MaxBytes)
            return TypedResults.Problem($"Files may be at most {storage.MaxBytes / (1024 * 1024)} MiB.", statusCode: StatusCodes.Status413PayloadTooLarge);

        var id = Guid.CreateVersion7();
        StoredFile stored;
        try
        {
            await using var stream = file.OpenReadStream();
            stored = await storage.SaveAsync(id, stream, ct);
        }
        catch (FileTooLargeException)
        {
            return TypedResults.Problem($"Files may be at most {storage.MaxBytes / (1024 * 1024)} MiB.", statusCode: StatusCodes.Status413PayloadTooLarge);
        }

        var isEncrypted = encrypted == true;
        var row = new FileRow
        {
            Id = id,
            UploaderId = user.Id()!.Value,
            FileName = isEncrypted ? EncryptedFileName : SafeFileName(file.FileName),
            ContentType = isEncrypted ? "application/octet-stream" : ContentSniffer.Sniff(stored.Head),
            SizeBytes = stored.Size,
            Sha256 = stored.Sha256,
            Encrypted = isEncrypted,
        };
        await files.InsertAsync(row);

        var url = EntryService.FileUrl(id);
        return TypedResults.Created(url, new FileDto(id, row.FileName, row.ContentType, row.SizeBytes, row.Encrypted, url));
    }

    /// <summary>
    /// Serves a file to its uploader, to anyone who can see an entry it is attached to, and to
    /// everyone when it is a profile picture.
    /// Files of protected entries are ciphertext, so they are served like any other.
    /// </summary>
    private static async Task<Results<FileStreamHttpResult, NotFound>> Download(
        Guid id, HttpContext ctx, FileRepository files, EntryRepository entries, FileStorage storage, ClaimsPrincipal user,
        Bytelog.Api.Users.ProfileRepository profiles)
    {
        var row = await files.GetAsync(id);
        if (row is null) return TypedResults.NotFound();

        var viewerId = user.Id();
        if (row.UploaderId != viewerId && !await profiles.IsAvatarAsync(id))
        {
            var attached = await files.GetAttachedEntryIdsAsync(id);
            var access = await entries.GetChainAccessAsync(attached, viewerId);
            if (!attached.Any(e => !access.GetValueOrDefault(e, ChainAccess.Missing).PrivateBlocked))
                return TypedResults.NotFound();
        }

        var stream = storage.OpenRead(id);
        if (stream is null) return TypedResults.NotFound();

        var headers = ctx.Response.Headers;
        headers[HeaderNames.ContentSecurityPolicy] = "default-src 'none'; img-src 'self'; sandbox";
        headers[HeaderNames.CacheControl] = "private, max-age=3600";
        headers[HeaderNames.ETag] = "\"" + Convert.ToHexStringLower(row.Sha256) + "\"";

        var inline = ContentSniffer.IsInlineSafe(row.ContentType);
        var disposition = new ContentDispositionHeaderValue(inline ? "inline" : "attachment");
        disposition.SetHttpFileName(row.FileName);
        headers[HeaderNames.ContentDisposition] = disposition.ToString();

        return TypedResults.Stream(stream, inline ? row.ContentType : "application/octet-stream", enableRangeProcessing: true);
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

