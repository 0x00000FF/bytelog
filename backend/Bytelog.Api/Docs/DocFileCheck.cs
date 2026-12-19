using Bytelog.Api.Data;
using Bytelog.Api.Entries;

namespace Bytelog.Api.Docs;

/// <summary>
/// The files a plain document shows must be real uploads of its author (or already part of the
/// entry), unencrypted, and the very bytes the document describes: same size, same SHA-256.
/// </summary>
public static class DocFileCheck
{
    /// <returns>An error code for the "body" field, or null when every file checks out.</returns>
    public static async Task<string?> CheckAsync(FileRepository files, long authorId, long? entryId, EntryDraft draft)
    {
        var wanted = draft.DocFiles ?? [];
        var found = (await files.GetManyAsync(wanted.Select(f => f.Id).ToList(), entryId)).ToDictionary(x => x.Id);
        foreach (var f in wanted)
        {
            if (!found.TryGetValue(f.Id, out var row) || row.Encrypted || !(row.UploaderId == authorId || row.Attached))
                return $"doc.file|{f.Path}";
            if (row.SizeBytes != f.Size || Convert.ToHexStringLower(row.Sha256) != f.Sha256)
                return $"doc.file_mismatch|{f.Path}";
            // Shown as a picture: the server must agree it is one.
            if (f.Image && !(Files.ContentSniffer.IsInlineSafe(row.ContentType) && row.ContentType.StartsWith("image/", StringComparison.Ordinal)))
                return $"doc.file_not_image|{f.Path}";
        }
        if (draft.DocPreviews is { Count: > 0 } previews)
        {
            var existing = await files.ExistingPreviewImagesAsync(previews.Select(p => p.Id).ToList());
            if (previews.FirstOrDefault(p => !existing.Contains(p.Id)) is { Path: { } missing }) return $"doc.preview|{missing}";
        }
        return null;
    }
}
