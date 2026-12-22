using System.Text.Json;
using Bytelog.Api.Text;

namespace Bytelog.Api.Entries;

/// <summary>What a thread is: a post with its comments, or a guestbook entry with its replies.</summary>
public static class EntryKinds
{
    public const string Post = "post";
    public const string Guestbook = "guestbook";
}

/// <summary>
/// What a guestbook entry (and every reply in its thread) may hold: public or private, and a body that
/// is a document with the features the admin gives the guestbook (<see cref="Editor.EditorDocCheck"/>;
/// by default paragraphs and pictures). Pictures only from members and SNS accounts. Everything else is
/// refused, never dropped: a title, category, tags, attachments, references, protection, translation.
/// Error codes are "guestbook.…" (the document's are "editor.not_allowed|…" and "doc.…").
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

    /// <summary>
    /// A draft for a guestbook entry or reply (what the guestbook composer saves): a visibility and a
    /// document, never sealed, nothing else. The document must already be one the entry could be saved
    /// with under <paramref name="editor"/> (the defaults when none is given). Null when it may be stored.
    /// </summary>
    public static string? CheckDraft(JsonElement data, bool @sealed, bool allowImages, Editor.EditorPolicy? editor = null)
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
                    if (Editor.EditorDocCheck.Check(doc.Root, Editor.EditorContexts.Guestbook, editor ?? Editor.EditorPolicy.Default,
                            allowImages) is { } e) return e;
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
