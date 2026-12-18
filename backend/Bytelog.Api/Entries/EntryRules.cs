using System.Text.RegularExpressions;
using Bytelog.Api.Text;

namespace Bytelog.Api.Entries;

/// <summary>A reference: another entry (by public id) or an external URL.</summary>
public sealed record EntryReferenceInput(string? EntryId, string? Url, string? Label);

/// <summary>
/// Client-side encryption result for a protected entry. All binary values are base64.
/// Key = PBKDF2-HMAC-SHA256(password, salt, iterations, 256 bit); cipher = AES-256-GCM with a 96-bit IV.
/// </summary>
public sealed record ProtectionInput(int? Iterations, string? Salt, string? Iv, string? Ciphertext);

/// <summary>Body of POST /api/entries. Without parentId it is a post; with one, a reply. Same shape either way.</summary>
public sealed record CreateEntryRequest(
    string? ParentId, string? Visibility, string? Category, string? Title, string? Body, string[]? Tags, Guid[]? FileIds,
    EntryReferenceInput[]? References, ProtectionInput? Protection);

/// <summary>Replaces the whole entry: a missing category means "uncategorized".</summary>
public sealed record UpdateEntryRequest(
    string? Visibility, string? Category, string? Title, string? Body, string[]? Tags, Guid[]? FileIds,
    EntryReferenceInput[]? References, ProtectionInput? Protection);

public sealed record ReferenceDraft(string? EntryId, string? Url, string? Label);

public sealed record ProtectionDraft(int Iterations, byte[] Salt, byte[] Iv, byte[] Ciphertext);

/// <summary>A validated, normalized entry, ready to store.</summary>
/// <param name="Category">Category slug, or null for none. Only top-level entries have one.</param>
public sealed record EntryDraft(
    Visibility Visibility, string? Category, string? Title, string Body, IReadOnlyList<string> Tags,
    IReadOnlyList<Guid> FileIds, IReadOnlyList<ReferenceDraft> References, ProtectionDraft? Protection);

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
    public const int MaxCategoryNameLength = 50;

    // Protected entries. 600k iterations is OWASP's PBKDF2-HMAC-SHA256 recommendation.
    public const int MinKdfIterations = 600_000;
    public const int MaxKdfIterations = 10_000_000;
    public const int MinSaltBytes = 16;
    public const int MaxSaltBytes = 64;
    public const int IvBytes = 12;
    public const int GcmTagBytes = 16;
    public const int MaxCiphertextBytes = 2 * 1024 * 1024;

    /// <summary>
    /// Validates and normalizes one entry, whether it is a post or a reply.
    /// Top-level entries need a title. Every entry needs some content: a body, a file or a
    /// reference — or, when protected, its ciphertext (which holds body, references and file names).
    /// </summary>
    public static bool TryValidate(
        bool isRoot, string? visibility, string? category, string? title, string? body, string[]? tags, Guid[]? fileIds,
        EntryReferenceInput[]? references, ProtectionInput? protection,
        out EntryDraft draft, out Dictionary<string, string[]> errors)
    {
        errors = [];
        draft = null!;

        if (!VisibilityNames.TryParse(visibility, out var vis))
            errors["visibility"] = ["Visibility must be one of public, unlisted, protected, private."];
        var isProtected = vis == Visibility.Protected;

        string? categorySlug = null;
        if (!string.IsNullOrWhiteSpace(category))
        {
            if (!isRoot) errors["category"] = ["Only top-level entries (posts) have a category."];
            else if (!TryNormalizeSlug(category, out var slug)) errors["category"] = ["Invalid category."];
            else categorySlug = slug;
        }

        var t = PlainText.Normalize(title, singleLine: true);
        if (isRoot && t.Length == 0) errors["title"] = ["Title is required for a top-level entry."];
        else if (PlainText.Length(t) > MaxTitleLength) errors["title"] = [$"Title must be at most {MaxTitleLength} characters."];
        else if (isProtected && !isRoot && t.Length > 0)
            errors["title"] = ["A protected reply keeps its title inside the ciphertext."];

        var b = PlainText.Normalize(body);
        if (PlainText.Length(b) > MaxBodyLength) errors["body"] = [$"Body must be at most {MaxBodyLength} characters."];
        if (isProtected && b.Length > 0) errors["body"] = ["A protected entry keeps its body inside the ciphertext."];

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
        if (isProtected && refList.Length > 0)
            errors["references"] = ["A protected entry keeps its references inside the ciphertext."];
        else if (refList.Length > MaxReferences)
            errors["references"] = [$"At most {MaxReferences} references."];
        else
        {
            for (var i = 0; i < refList.Length; i++)
            {
                var r = refList[i];
                var key = $"references[{i}]";
                var label = PlainText.Normalize(r.Label, singleLine: true);
                if (PlainText.Length(label) > MaxLabelLength) { errors[key] = [$"Label must be at most {MaxLabelLength} characters."]; continue; }
                var labelOrNull = label.Length == 0 ? null : label;

                var hasEntry = !string.IsNullOrWhiteSpace(r.EntryId);
                var hasUrl = !string.IsNullOrWhiteSpace(r.Url);
                if (hasEntry == hasUrl) { errors[key] = ["Give exactly one of entryId or url."]; continue; }

                if (hasEntry)
                {
                    var id = r.EntryId!.Trim();
                    if (!PublicId.IsValid(id)) { errors[key] = ["Invalid entry id."]; continue; }
                    if (!refs.Any(x => x.EntryId == id)) refs.Add(new ReferenceDraft(id, null, labelOrNull));
                }
                else
                {
                    if (!TryNormalizeUrl(r.Url!, out var url)) { errors[key] = ["URL must be an absolute http(s) URL."]; continue; }
                    if (!refs.Any(x => x.Url == url)) refs.Add(new ReferenceDraft(null, url, labelOrNull));
                }
            }
        }

        ProtectionDraft? prot = null;
        if (isProtected)
        {
            if (!TryValidateProtection(protection, out prot, out var protError)) errors["protection"] = [protError];
        }
        else if (protection is not null)
        {
            errors["protection"] = ["Only protected entries carry encryption parameters."];
        }

        if (!isProtected && b.Length == 0 && files.Count == 0 && refs.Count == 0 && !errors.ContainsKey("body"))
            errors["body"] = ["An entry needs a body, a file or a reference."];

        if (errors.Count > 0) return false;
        draft = new EntryDraft(vis, categorySlug, t.Length == 0 ? null : t, b, normTags, files, refs, prot);
        return true;
    }

    private static bool TryValidateProtection(ProtectionInput? p, out ProtectionDraft? draft, out string error)
    {
        draft = null;
        error = "";
        if (p is null) { error = "A protected entry needs encryption parameters."; return false; }
        if (p.Iterations is not { } iter || iter < MinKdfIterations || iter > MaxKdfIterations)
        {
            error = $"iterations must be between {MinKdfIterations} and {MaxKdfIterations}.";
            return false;
        }
        if (!TryBase64(p.Salt, out var salt) || salt.Length is < MinSaltBytes or > MaxSaltBytes)
        {
            error = $"salt must be {MinSaltBytes}-{MaxSaltBytes} bytes of base64.";
            return false;
        }
        if (!TryBase64(p.Iv, out var iv) || iv.Length != IvBytes)
        {
            error = $"iv must be {IvBytes} bytes of base64.";
            return false;
        }
        if (!TryBase64(p.Ciphertext, out var ct) || ct.Length <= GcmTagBytes || ct.Length > MaxCiphertextBytes)
        {
            error = $"ciphertext must be base64, longer than the GCM tag and at most {MaxCiphertextBytes} bytes.";
            return false;
        }
        draft = new ProtectionDraft(iter, salt, iv, ct);
        return true;
    }

    private static bool TryBase64(string? s, out byte[] bytes)
    {
        bytes = [];
        if (string.IsNullOrEmpty(s)) return false;
        var buf = new byte[s.Length * 3 / 4 + 3];
        if (!Convert.TryFromBase64String(s, buf, out var n)) return false;
        bytes = buf[..n];
        return true;
    }

    public static bool TryNormalizeTag(string? raw, out string tag)
    {
        tag = PlainText.Normalize(raw, singleLine: true).TrimStart('#').Trim().ToLowerInvariant();
        tag = WhitespaceRun().Replace(tag, "-");
        return tag.Length > 0 && PlainText.Length(tag) <= MaxTagLength && TagPattern().IsMatch(tag);
    }

    /// <summary>Category slugs follow the tag rules: lower-case letters, digits, '-' and '_' (Hangul included).</summary>
    public static bool TryNormalizeSlug(string? raw, out string slug) => TryNormalizeTag(raw, out slug);

    public static bool TryNormalizeCategoryName(string? raw, out string name)
    {
        name = PlainText.Normalize(raw, singleLine: true);
        return name.Length > 0 && PlainText.Length(name) <= MaxCategoryNameLength;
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
