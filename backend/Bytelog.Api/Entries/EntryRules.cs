using System.Text.RegularExpressions;
using Bytelog.Api.Text;

namespace Bytelog.Api.Entries;

public sealed record EntryReferenceInput(long? EntryId, string? Url, string? Label);

/// <summary>Body of POST /api/entries. Without parentId it is a post; with one, a reply. Same shape either way.</summary>
public sealed record CreateEntryRequest(
    long? ParentId, string? Title, string? Body, string[]? Tags, Guid[]? FileIds, EntryReferenceInput[]? References);

public sealed record UpdateEntryRequest(
    string? Title, string? Body, string[]? Tags, Guid[]? FileIds, EntryReferenceInput[]? References);

public sealed record ReferenceDraft(long? EntryId, string? Url, string? Label);

/// <summary>A validated, normalized entry, ready to store.</summary>
public sealed record EntryDraft(
    string? Title, string Body, IReadOnlyList<string> Tags, IReadOnlyList<Guid> FileIds, IReadOnlyList<ReferenceDraft> References);

public static partial class EntryRules
{
    public const int MaxTitleLength = 200;
    public const int MaxBodyLength = 100_000;
    public const int MaxTags = 10;
    public const int MaxTagLength = 32;
    public const int MaxFiles = 10;
    public const int MaxReferences = 20;
    public const int MaxUrlLength = 2048;
    public const int MaxLabelLength = 200;

    /// <summary>
    /// Validates and normalizes one entry. Top-level entries need a title; every entry needs some
    /// content (body, a file or a reference).
    /// </summary>
    public static bool TryValidate(
        bool isRoot, string? title, string? body, string[]? tags, Guid[]? fileIds, EntryReferenceInput[]? references,
        out EntryDraft draft, out Dictionary<string, string[]> errors)
    {
        errors = [];
        draft = null!;

        var t = PlainText.Normalize(title, singleLine: true);
        if (isRoot && t.Length == 0) errors["title"] = ["Title is required for a top-level entry."];
        else if (PlainText.Length(t) > MaxTitleLength) errors["title"] = [$"Title must be at most {MaxTitleLength} characters."];

        var b = PlainText.Normalize(body);
        if (PlainText.Length(b) > MaxBodyLength) errors["body"] = [$"Body must be at most {MaxBodyLength} characters."];

        var normTags = new List<string>();
        foreach (var raw in tags ?? [])
        {
            if (!TryNormalizeTag(raw, out var tag))
            {
                errors["tags"] = [$"Invalid tag '{raw}'. Use letters, digits, '-' or '_' (max {MaxTagLength})."];
                break;
            }
            if (!normTags.Contains(tag)) normTags.Add(tag);
        }
        if (normTags.Count > MaxTags) errors["tags"] = [$"At most {MaxTags} tags."];

        var files = (fileIds ?? []).Distinct().ToList();
        if (files.Count > MaxFiles) errors["fileIds"] = [$"At most {MaxFiles} files."];
        if (files.Contains(Guid.Empty)) errors["fileIds"] = ["Invalid file id."];

        var refs = new List<ReferenceDraft>();
        var refList = references ?? [];
        if (refList.Length > MaxReferences) errors["references"] = [$"At most {MaxReferences} references."];
        for (var i = 0; i < refList.Length && i < MaxReferences; i++)
        {
            var r = refList[i];
            var key = $"references[{i}]";
            var label = PlainText.Normalize(r.Label, singleLine: true);
            if (PlainText.Length(label) > MaxLabelLength) { errors[key] = [$"Label must be at most {MaxLabelLength} characters."]; continue; }
            var labelOrNull = label.Length == 0 ? null : label;

            var hasUrl = !string.IsNullOrWhiteSpace(r.Url);
            if (r.EntryId is not null == hasUrl) { errors[key] = ["Give exactly one of entryId or url."]; continue; }

            if (r.EntryId is { } id)
            {
                if (id <= 0) { errors[key] = ["Invalid entry id."]; continue; }
                if (!refs.Any(x => x.EntryId == id)) refs.Add(new ReferenceDraft(id, null, labelOrNull));
            }
            else
            {
                if (!TryNormalizeUrl(r.Url!, out var url)) { errors[key] = ["URL must be an absolute http(s) URL."]; continue; }
                if (!refs.Any(x => x.Url == url)) refs.Add(new ReferenceDraft(null, url, labelOrNull));
            }
        }

        if (b.Length == 0 && files.Count == 0 && refs.Count == 0 && !errors.ContainsKey("body"))
            errors["body"] = ["An entry needs a body, a file or a reference."];

        if (errors.Count > 0) return false;
        draft = new EntryDraft(t.Length == 0 ? null : t, b, normTags, files, refs);
        return true;
    }

    public static bool TryNormalizeTag(string? raw, out string tag)
    {
        tag = PlainText.Normalize(raw, singleLine: true).TrimStart('#').Trim().ToLowerInvariant();
        tag = WhitespaceRun().Replace(tag, "-");
        return tag.Length > 0 && PlainText.Length(tag) <= MaxTagLength && TagPattern().IsMatch(tag);
    }

    public static bool TryNormalizeUrl(string raw, out string url)
    {
        url = raw.Trim();
        if (url.Length > MaxUrlLength || url.Any(char.IsWhiteSpace) || url.Any(char.IsControl)) return false;
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)) return false;
        if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) return false;
        if (!string.IsNullOrEmpty(uri.UserInfo)) return false; // https://trusted.example@evil.example
        url = uri.AbsoluteUri;
        return url.Length <= MaxUrlLength;
    }

    [GeneratedRegex(@"^[\p{L}\p{N}][\p{L}\p{N}\p{M}_-]*$")]
    private static partial Regex TagPattern();

    [GeneratedRegex(@"\s+")]
    private static partial Regex WhitespaceRun();
}
