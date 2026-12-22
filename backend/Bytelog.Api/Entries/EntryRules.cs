using System.Text.RegularExpressions;
using Bytelog.Api.Text;

namespace Bytelog.Api.Entries;

/// <summary>
/// A reference. Kind "entry": another entry (EntryId, Label?). Kind "web": Authors?, Title, Url.
/// Kind "publication": Authors, Date?, Title, Publisher?, Volume?, Issue?, PageStart?, PageEnd?, and Doi or Url.
/// Without Kind it is inferred: EntryId → entry; any publication-only field → publication; else web.
/// </summary>
public sealed record EntryReferenceInput(
    string? Kind = null, string? EntryId = null, string? Label = null,
    string? Authors = null, string? Title = null, string? Date = null, string? Publisher = null,
    string? Volume = null, string? Issue = null, string? PageStart = null, string? PageEnd = null,
    string? Doi = null, string? Url = null);

/// <summary>
/// Client-side encryption result for a protected entry. All binary values are base64.
/// Key = PBKDF2-HMAC-SHA256(password, salt, iterations, 256 bit); cipher = AES-256-GCM with a 96-bit IV.
/// A protected post also carries <see cref="AccessToken"/>: HMAC-SHA256(key, "bytelog:access:v1"),
/// of which only the SHA-256 is stored (see <see cref="AccessProof"/>). Replies carry none.
/// </summary>
public sealed record ProtectionInput(int? Iterations, string? Salt, string? Iv, string? Ciphertext, string? AccessToken = null);

/// <summary>Body of POST /api/entries. Without parentId it is a post; with one, a reply. Same shape either way.</summary>
/// <see cref="Format"/> is "text" (the default: plain text) or "doc" (a block document, see <see cref="Docs.DocRules"/>),
/// whose <see cref="Body"/> may be sent as the document's JSON text or as the object itself.
public sealed record CreateEntryRequest(
    string? ParentId, string? Visibility, string? Category, string? Title,
    [property: System.Text.Json.Serialization.JsonConverter(typeof(Docs.BodyJsonConverter))] string? Body,
    string[]? Tags, Guid[]? FileIds,
    EntryReferenceInput[]? References, ProtectionInput? Protection, string? Lang = null, string[]? TranslateTo = null,
    string? Format = null, DateTimeOffset? PublishAt = null);

/// <summary>
/// Replaces the whole entry: a missing category means "uncategorized". When a post's protection
/// changes, <see cref="Replies"/> carries every live reply re-encoded to match. A post's
/// <see cref="Lang"/> and <see cref="TranslateTo"/> are replaced too (missing: none).
/// </summary>
public sealed record UpdateEntryRequest(
    string? Visibility, string? Category, string? Title,
    [property: System.Text.Json.Serialization.JsonConverter(typeof(Docs.BodyJsonConverter))] string? Body,
    string[]? Tags, Guid[]? FileIds,
    EntryReferenceInput[]? References, ProtectionInput? Protection, ReplyRewriteInput[]? Replies = null,
    string? Lang = null, string[]? TranslateTo = null, string? Format = null,
    DateTimeOffset? PublishAt = null, bool Republish = false);

/// <summary>One reply, as read at <see cref="Revision"/>, re-encoded for its post's new protection.</summary>
public sealed record ReplyRewriteInput(
    string? Id, int? Revision, string? Visibility, string? Title, string? Body, string[]? Tags, Guid[]? FileIds,
    EntryReferenceInput[]? References, ProtectionInput? Protection);

public static class ReferenceKinds
{
    public const string Entry = "entry";
    public const string Web = "web";
    public const string Publication = "publication";
}

/// <summary>A validated reference; fields that do not apply to its kind are null.</summary>
public sealed record ReferenceDraft(
    string Kind, string? EntryId = null, string? Label = null,
    string? Authors = null, string? Title = null, string? Date = null, string? Publisher = null,
    string? Volume = null, string? Issue = null, string? PageStart = null, string? PageEnd = null,
    string? Doi = null, string? Url = null);

/// <param name="AccessHash">SHA-256 of a post's access token; null for replies (and when none was sent).</param>
public sealed record ProtectionDraft(int Iterations, byte[] Salt, byte[] Iv, byte[] Ciphertext, byte[]? AccessHash = null);

/// <summary>A validated, normalized entry, ready to store.</summary>
/// <param name="Category">Category slug, or null for none. Only top-level entries have one.</param>
/// <param name="Lang">The language a post is written in ("ko", "en", "ja"), or null. Replies have none.</param>
/// <param name="TranslateTo">Languages to translate a post into automatically (see <see cref="Translation.TranslationRules"/>).</param>
/// <param name="Format">"text" or "doc" (<see cref="Docs.BodyFormats"/>). A plain document's Body is its canonical JSON.</param>
/// <param name="BodyText">A plain document's text (search, excerpts); null for text bodies and protected posts.</param>
/// <param name="DocFiles">The files a plain document shows, to check against the uploads; empty otherwise.</param>
public sealed record EntryDraft(
    Visibility Visibility, string? Category, string? Title, string Body, IReadOnlyList<string> Tags,
    IReadOnlyList<Guid> FileIds, IReadOnlyList<ReferenceDraft> References, ProtectionDraft? Protection,
    string? Lang = null, IReadOnlyList<string>? TranslateTo = null, string Format = Docs.BodyFormats.Text,
    string? BodyText = null, IReadOnlyList<Docs.DocFile>? DocFiles = null, IReadOnlyList<(Guid Id, string Path)>? DocPreviews = null,
    string Kind = EntryKinds.Post, IReadOnlyList<Docs.DocPlugin>? DocPlugins = null)
{
    public bool IsGuestbook => Kind == EntryKinds.Guestbook;

    public bool IsDoc => Format == Docs.BodyFormats.Doc;

    public IReadOnlyList<string> Targets => TranslateTo ?? [];

    /// <summary>The content is ciphertext: a protected post, or a reply in a protected post's thread.</summary>
    public bool Encrypted => Protection is not null;

    /// <summary>A private post waiting to go public at this time (UTC); not part of its revisions.</summary>
    public DateTime? PublishAt { get; init; }
}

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
    public const int MaxAuthorsLength = 500;
    public const int MaxCitationTitleLength = 300;
    public const int MaxPublisherLength = 200;
    public const int MaxShortFieldLength = 20;   // volume, issue, pages
    public const int MaxDoiLength = 200;
    public const int MaxCategoryNameLength = 50;
    /// <summary>How far ahead a post may be scheduled to go public.</summary>
    public static readonly TimeSpan MaxSchedule = TimeSpan.FromDays(366 * 5);

    /// <summary>
    /// Checks when a post is to go public: only a post (not a reply or a guestbook entry), only one
    /// stored as private until then, and only in the future (within <see cref="MaxSchedule"/>).
    /// The time is kept to the minute.
    /// </summary>
    public static bool TryValidatePublishAt(DateTimeOffset? at, bool isRoot, EntryDraft draft, DateTime nowUtc,
        out DateTime? publishAt, out Dictionary<string, string[]> errors)
    {
        publishAt = null;
        errors = [];
        if (at is not { } t) return true;
        var utc = t.UtcDateTime;
        utc = new DateTime(utc.Ticks - utc.Ticks % TimeSpan.TicksPerMinute, DateTimeKind.Utc);
        string? error = !isRoot || draft.IsGuestbook || draft.Visibility != Visibility.Private ? "entry.schedule_invalid"
            : utc <= nowUtc ? "entry.schedule_past"
            : utc > nowUtc + MaxSchedule ? "entry.schedule_far"
            : null;
        if (error is not null)
        {
            errors["publishAt"] = [error];
            return false;
        }
        publishAt = utc;
        return true;
    }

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
    /// reference — or, when encrypted, its ciphertext (which holds body, references and file names).
    /// A post picks any visibility and is encrypted exactly when protected. A reply is public or
    /// private, and is encrypted when it carries protection parameters; whether it must be is the
    /// thread's call (its post's protection), checked when it is stored.
    /// Only posts have a language and translation targets; protected ones cannot be translated.
    /// Posts and comments alike may be documents (format "doc"). A plain document is validated and normalized here,
    /// then held to the features its context has (<see cref="Editor.EditorDocCheck"/> with <paramref name="editor"/>,
    /// or the defaults when none is given): pictures only when <paramref name="allowImages"/>,
    /// and its files are the files it shows (<paramref name="fileIds"/> is ignored); whether they are
    /// the author's uploads is checked against the database when it is stored. A protected document
    /// is ciphertext: it names its (encrypted) files in <paramref name="fileIds"/>, up to <see cref="Docs.DocRules.MaxFiles"/>.
    /// Entries of a guestbook thread (<paramref name="kind"/>) are checked by <see cref="GuestbookRules"/> first:
    /// any field it refuses fails them at once; they need no title, and their replies are documents too.
    /// </summary>
    public static bool TryValidate(
        bool isRoot, string? visibility, string? category, string? title, string? body, string[]? tags, Guid[]? fileIds,
        EntryReferenceInput[]? references, ProtectionInput? protection,
        out EntryDraft draft, out Dictionary<string, string[]> errors, string? lang = null, string[]? translateTo = null,
        string? format = null, string kind = EntryKinds.Post, bool allowImages = true, IReadOnlyCollection<string>? langs = null,
        Editor.EditorPolicy? editor = null)
    {
        errors = [];
        draft = null!;
        var guestbook = kind == EntryKinds.Guestbook;
        if (guestbook)
        {
            errors = GuestbookRules.CheckFields(visibility, category, title, tags, fileIds, references, protection, lang, translateTo, format);
            if (errors.Count > 0) return false;
        }
        else if (kind != EntryKinds.Post)
        {
            throw new ArgumentOutOfRangeException(nameof(kind), kind, "Unknown entry kind");
        }

        if (!VisibilityNames.TryParse(visibility, out var vis))
            errors["visibility"] = ["entry.visibility_invalid"];
        else if (!isRoot && vis is not (Visibility.Public or Visibility.Private))
            errors["visibility"] = ["reply.visibility"];
        var isProtected = isRoot ? vis == Visibility.Protected : protection is not null;

        string? categorySlug = null;
        if (!string.IsNullOrWhiteSpace(category))
        {
            if (!isRoot) errors["category"] = ["reply.no_category"];
            else if (!TryNormalizeSlug(category, out var slug)) errors["category"] = ["category.invalid"];
            else categorySlug = slug;
        }

        var t = PlainText.Normalize(title, singleLine: true);
        if (isRoot && t.Length == 0 && !guestbook) errors["title"] = ["entry.title_required"];
        else if (PlainText.Length(t) > MaxTitleLength) errors["title"] = [$"entry.title_too_long|{MaxTitleLength}"];
        else if (isProtected && !isRoot && t.Length > 0)
            errors["title"] = ["protection.invalid"];

        if (!Docs.BodyFormats.TryParse(format, out var fmt)) errors["format"] = ["doc.format"];
        var isDoc = fmt == Docs.BodyFormats.Doc;

        string b;
        Docs.ValidDoc? doc = null;
        if (isDoc && !isProtected && !string.IsNullOrEmpty(body))
        {
            if (Docs.DocRules.TryValidate(body, out var valid, out var docError)) { doc = valid; b = valid.Json; }
            else { errors["body"] = [docError]; b = ""; }
            if (doc is not null && Editor.EditorDocCheck.Check(doc.Root, Editor.EditorContexts.Of(isRoot, kind),
                    editor ?? Editor.EditorPolicy.Default, allowImages) is { } featureError)
                errors["body"] = [featureError];
        }
        else
        {
            b = isDoc ? body ?? "" : PlainText.Normalize(body);
            if (!isDoc && PlainText.Length(b) > MaxBodyLength) errors["body"] = [$"entry.body_too_long|{MaxBodyLength}"];
            if (isProtected && b.Length > 0) errors["body"] = ["protection.invalid"];
        }

        // Tags sort posts; a comment has none (like a category).
        if (!isRoot && tags is { Length: > 0 }) errors["tags"] = ["reply.no_tags"];

        var normTags = new List<string>();
        foreach (var raw in isRoot ? tags ?? [] : [])
        {
            if (!TryNormalizeTag(raw, out var tag))
            {
                errors["tags"] = [$"tag.format|{MaxTagLength}"];
                break;
            }
            if (!normTags.Contains(tag)) normTags.Add(tag);
        }
        if (normTags.Count > MaxTags) errors["tags"] = [$"tag.too_many|{MaxTags}"];

        var files = doc is not null ? doc.Files.Select(f => f.Id).Distinct().ToList() : (fileIds ?? []).Distinct().ToList();
        var maxFiles = isDoc ? Docs.DocRules.MaxFiles : MaxFiles;
        if (files.Count > maxFiles) errors[doc is not null ? "body" : "fileIds"] = [$"file.too_many|{maxFiles}"];
        if (files.Contains(Guid.Empty)) errors["fileIds"] = ["file.invalid"];

        var refs = new List<ReferenceDraft>();
        var refList = references ?? [];
        if (isProtected && refList.Length > 0)
            errors["references"] = ["protection.invalid"];
        else if (refList.Length > MaxReferences)
            errors["references"] = [$"reference.too_many|{MaxReferences}"];
        else
        {
            for (var i = 0; i < refList.Length; i++)
            {
                var key = $"references[{i}]";
                if (!TryValidateReference(refList[i], out var r, out var error)) { errors[key] = [error]; continue; }
                if (!refs.Any(x => SameReference(x, r))) refs.Add(r);
            }
        }

        ProtectionDraft? prot = null;
        if (isProtected)
        {
            if (!TryValidateProtection(protection, out prot, out var protError)) errors["protection"] = [protError];
            else if (protection!.AccessToken is { } token)
            {
                if (!isRoot || !AccessProof.TryParse(token, out var raw)) errors["protection"] = ["protection.invalid"];
                else prot = prot! with { AccessHash = AccessProof.Hash(raw) };
            }
        }
        else if (protection is not null)
        {
            errors["protection"] = ["protection.invalid"];
        }

        // A document needs text, or to be exactly one image or one video (a photo or video post);
        // a guestbook entry may also be just pictures.
        if (doc is not null && doc.Shape == "empty" && !(guestbook && doc.Files.Count > 0) && !errors.ContainsKey("body"))
            errors["body"] = ["doc.empty"];
        if (doc is null && !isProtected && b.Length == 0 && files.Count == 0 && refs.Count == 0 && !errors.ContainsKey("body"))
            errors["body"] = [isDoc ? "doc.empty" : "entry.empty"];

        Translation.TranslationRules.TryValidate(isRoot, isProtected, lang, translateTo, out var normLang, out var targets, errors, langs);

        if (errors.Count > 0) return false;
        draft = new EntryDraft(vis, categorySlug, t.Length == 0 ? null : t, b, normTags, files, refs, prot, normLang, targets,
            isDoc ? Docs.BodyFormats.Doc : Docs.BodyFormats.Text, doc is null ? null : Docs.DocText.Searchable(doc.Root, doc.Text),
            doc?.Files ?? [], doc?.PreviewImages ?? [], kind, doc?.Plugins ?? []);
        return true;
    }

    /// <summary>Validates and normalizes one reference; see <see cref="EntryReferenceInput"/>.</summary>
    public static bool TryValidateReference(EntryReferenceInput input, out ReferenceDraft draft, out string error)
    {
        draft = null!;
        error = "";
        string? Clean(string? v) { var t = PlainText.Normalize(v, singleLine: true); return t.Length == 0 ? null : t; }
        bool TooLong(string? v, int max) => v is not null && PlainText.Length(v) > max;

        var kind = input.Kind?.Trim().ToLowerInvariant() is { Length: > 0 } k ? k
            : !string.IsNullOrWhiteSpace(input.EntryId) ? ReferenceKinds.Entry
            : new[] { input.Date, input.Publisher, input.Volume, input.Issue, input.PageStart, input.PageEnd, input.Doi }
                .Any(v => !string.IsNullOrWhiteSpace(v)) ? ReferenceKinds.Publication
            : ReferenceKinds.Web;

        switch (kind)
        {
            case ReferenceKinds.Entry:
            {
                var id = input.EntryId?.Trim();
                if (!PublicId.IsValid(id)) { error = "reference.entry_invalid"; return false; }
                var label = Clean(input.Label);
                if (TooLong(label, MaxLabelLength)) { error = $"reference.label_too_long|{MaxLabelLength}"; return false; }
                draft = new ReferenceDraft(ReferenceKinds.Entry, EntryId: id, Label: label);
                return true;
            }
            case ReferenceKinds.Web:
            {
                var title = Clean(input.Title);
                var authors = Clean(input.Authors);
                if (title is null) { error = "reference.title_required"; return false; }
                if (string.IsNullOrWhiteSpace(input.Url) || !TryNormalizeUrl(input.Url, out var url))
                { error = "reference.url_required"; return false; }
                if (TooLong(title, MaxCitationTitleLength) || TooLong(authors, MaxAuthorsLength)) { error = "reference.too_long"; return false; }
                draft = new ReferenceDraft(ReferenceKinds.Web, Authors: authors, Title: title, Url: url);
                return true;
            }
            case ReferenceKinds.Publication:
            {
                var authors = Clean(input.Authors);
                var title = Clean(input.Title);
                var date = Clean(input.Date);
                var publisher = Clean(input.Publisher);
                var volume = Clean(input.Volume);
                var issue = Clean(input.Issue);
                var pageStart = Clean(input.PageStart);
                var pageEnd = Clean(input.PageEnd);
                if (authors is null || title is null) { error = "reference.authors_title_required"; return false; }
                if (date is not null && !DatePattern().IsMatch(date)) { error = "reference.date"; return false; }
                if (pageEnd is not null && pageStart is null) { error = "reference.page_start_required"; return false; }
                if (TooLong(authors, MaxAuthorsLength) || TooLong(title, MaxCitationTitleLength) || TooLong(publisher, MaxPublisherLength)
                    || new[] { volume, issue, pageStart, pageEnd }.Any(v => TooLong(v, MaxShortFieldLength)))
                { error = "reference.too_long"; return false; }

                string? doi = null, url = null;
                if (!string.IsNullOrWhiteSpace(input.Doi) && !TryNormalizeDoi(input.Doi, out doi)) { error = "reference.doi"; return false; }
                if (!string.IsNullOrWhiteSpace(input.Url) && !TryNormalizeUrl(input.Url, out url!)) { error = "reference.url"; return false; }
                if (doi is not null && url is not null) { error = "reference.doi_or_url"; return false; }

                draft = new ReferenceDraft(ReferenceKinds.Publication, Authors: authors, Title: title, Date: date,
                    Publisher: publisher, Volume: volume, Issue: issue, PageStart: pageStart, PageEnd: pageEnd, Doi: doi, Url: url);
                return true;
            }
            default:
                error = "reference.kind";
                return false;
        }
    }

    private static bool SameReference(ReferenceDraft a, ReferenceDraft b) => a.Kind == b.Kind && a.Kind switch
    {
        ReferenceKinds.Entry => a.EntryId == b.EntryId,
        ReferenceKinds.Web => a.Url == b.Url,
        _ => (a.Doi is not null && a.Doi == b.Doi) || (a.Title == b.Title && a.Authors == b.Authors && a.Date == b.Date),
    };

    /// <summary>A citation's date: YYYY, YYYY-MM or YYYY-MM-DD.</summary>
    public static bool IsCitationDate(string value) => DatePattern().IsMatch(value);

    /// <summary>Accepts "10.1000/xyz", "doi:10.1000/xyz" and doi.org URLs; returns "10.1000/xyz".</summary>
    public static bool TryNormalizeDoi(string raw, out string doi)
    {
        doi = raw.Trim();
        foreach (var prefix in new[] { "https://doi.org/", "http://doi.org/", "https://dx.doi.org/", "http://dx.doi.org/", "doi:" })
        {
            if (doi.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) { doi = doi[prefix.Length..].Trim(); break; }
        }
        return doi.Length <= MaxDoiLength && DoiPattern().IsMatch(doi);
    }

    private static bool TryValidateProtection(ProtectionInput? p, out ProtectionDraft? draft, out string error)
    {
        draft = null;
        error = "";
        if (p is null) { error = "protection.invalid"; return false; }
        if (p.Iterations is not { } iter || iter < MinKdfIterations || iter > MaxKdfIterations)
        {
            error = "protection.invalid";
            return false;
        }
        if (!TryBase64(p.Salt, out var salt) || salt.Length is < MinSaltBytes or > MaxSaltBytes)
        {
            error = "protection.invalid";
            return false;
        }
        if (!TryBase64(p.Iv, out var iv) || iv.Length != IvBytes)
        {
            error = "protection.invalid";
            return false;
        }
        if (!TryBase64(p.Ciphertext, out var ct) || ct.Length <= GcmTagBytes || ct.Length > MaxCiphertextBytes)
        {
            error = "protection.invalid";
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

    [GeneratedRegex(@"^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$")]
    private static partial Regex DatePattern();

    [GeneratedRegex(@"^10\.\d{4,9}/\S+$")]
    private static partial Regex DoiPattern();
}
