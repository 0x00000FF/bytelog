using System.Text.Json;
using System.Text.Json.Nodes;
using Bytelog.Api.Text;

namespace Bytelog.Api.Entries;

/// <summary>What a thread is: a post with its comments, or a guestbook entry with its replies.</summary>
public static class EntryKinds
{
    public const string Post = "post";
    public const string Guestbook = "guestbook";
}

/// <summary>
/// What a guestbook entry (and every reply in its thread) may hold: public or private, and a body
/// that is a document of plain paragraphs (line breaks included) and pictures, one block per row.
/// Pictures only from members and SNS accounts. Everything else is refused, never dropped: a
/// title, category, tags, attachments, references, protection, translation, other blocks, text
/// formatting, links, citations, captions, side-by-side or tall blocks, a chosen thumbnail.
/// Error codes are "guestbook.…", with the document path of the offending block where there is one.
/// </summary>
public static class GuestbookRules
{
    /// <summary>The entry's fields besides the body. Empty when nothing is out of place.</summary>
    public static Dictionary<string, string[]> CheckFields(
        string? visibility, string? category, string? title, string[]? tags, Guid[]? fileIds,
        EntryReferenceInput[]? references, ProtectionInput? protection, string? lang, string[]? translateTo, string? format)
    {
        var errors = new Dictionary<string, string[]>();
        if (PlainText.Normalize(title, singleLine: true).Length > 0) errors["title"] = ["guestbook.title"];
        if (!string.IsNullOrWhiteSpace(category)) errors["category"] = ["guestbook.category"];
        if (tags is { Length: > 0 }) errors["tags"] = ["guestbook.tags"];
        if (fileIds is { Length: > 0 }) errors["fileIds"] = ["guestbook.files"];
        if (references is { Length: > 0 }) errors["references"] = ["guestbook.references"];
        if (protection is not null) errors["protection"] = ["guestbook.protection"];
        if (!string.IsNullOrWhiteSpace(lang) || translateTo is { Length: > 0 }) errors["lang"] = ["guestbook.translation"];
        if (!VisibilityNames.TryParse(visibility, out var vis) || vis is not (Visibility.Public or Visibility.Private))
            errors["visibility"] = ["guestbook.visibility"];
        if (format?.Trim().ToLowerInvariant() != Docs.BodyFormats.Doc) errors["format"] = ["guestbook.format"];
        return errors;
    }

    private static readonly string[] Marks = ["b", "i", "u", "s", "code"];

    /// <summary>
    /// A validated document (<see cref="Docs.DocRules"/>'s canonical form) checked block by block.
    /// Null when it is a guestbook document.
    /// </summary>
    public static string? CheckDoc(JsonObject doc, bool allowImages)
    {
        if (doc["rows"] is not JsonArray rows) return "guestbook.block";
        for (var r = 0; r < rows.Count; r++)
        {
            var row = rows[r] as JsonObject;
            var blocks = row?["blocks"] as JsonArray;
            if (row is null || blocks is null) return $"guestbook.block|rows[{r}]";
            if (row.ContainsKey("widths") || row.ContainsKey("spans") || blocks.Count != 1)
                return $"guestbook.layout|rows[{r}].blocks[{Math.Min(1, blocks.Count - 1)}]";
            var path = $"rows[{r}].blocks[0]";
            var block = blocks[0] as JsonObject;
            switch (block?["type"]?.GetValue<string>())
            {
                case "paragraph":
                    if (CheckInlines(block["text"] as JsonArray, path) is { } inlineError) return inlineError;
                    break;
                case "image":
                    if (!allowImages) return $"guestbook.image|{path}";
                    if (block["caption"] is JsonArray { Count: > 0 }) return $"guestbook.caption|{path}";
                    break;
                default:
                    return $"guestbook.block|{path}";
            }
        }
        if (doc["refs"] is JsonArray { Count: > 0 }) return "guestbook.references";
        if (doc.ContainsKey("thumbnail")) return "guestbook.thumbnail";
        return null;
    }

    /// <summary>Text and line breaks only: no marks, notes, links or citations.</summary>
    private static string? CheckInlines(JsonArray? runs, string path)
    {
        foreach (var x in runs ?? [])
        {
            if (x is not JsonObject run) return $"guestbook.block|{path}";
            if (run.ContainsKey("ref")) return $"guestbook.citation|{path}";
            if (run.ContainsKey("href")) return $"guestbook.link|{path}";
            if (run.ContainsKey("note")) return $"guestbook.mark|{path}";
            if (Marks.Any(run.ContainsKey)) return $"guestbook.mark|{path}";
        }
        return null;
    }

    /// <summary>
    /// A draft for a guestbook entry or reply (what the guestbook composer saves): a visibility and a
    /// document, never sealed, nothing else. The document must already be one the entry could be saved
    /// with. Null when it may be stored.
    /// </summary>
    public static string? CheckDraft(JsonElement data, bool @sealed, bool allowImages)
    {
        if (@sealed) return "guestbook.protection";
        if (data.ValueKind != JsonValueKind.Object) return "guestbook.draft";
        foreach (var p in data.EnumerateObject())
        {
            switch (p.Name)
            {
                case "v":
                    if (p.Value.ValueKind != JsonValueKind.Number || !p.Value.TryGetInt32(out var v) || v != 1) return "guestbook.draft";
                    break;
                case "visibility":
                    if (p.Value.ValueKind != JsonValueKind.String || p.Value.GetString() is not ("public" or "private"))
                        return "guestbook.visibility";
                    break;
                case "doc":
                    if (!Docs.DocRules.TryValidate(p.Value.GetRawText(), out var doc, out var docError)) return docError;
                    if (CheckDoc(doc.Root, allowImages) is { } e) return e;
                    break;
                default:
                    return DraftFieldError(p.Name);
            }
        }
        return null;
    }

    private static string DraftFieldError(string name) => name switch
    {
        "title" => "guestbook.title",
        "category" => "guestbook.category",
        "tags" => "guestbook.tags",
        "refs" or "references" => "guestbook.references",
        "plainFiles" or "encryptedFiles" or "fileIds" => "guestbook.files",
        "lang" or "translateTo" => "guestbook.translation",
        "body" or "format" => "guestbook.format",
        "protection" => "guestbook.protection",
        _ => "guestbook.draft",
    };
}
