namespace Bytelog.Api.Entries;

/// <param name="Name">What to show: the display name or username; for guests "이름(192.168.*.*)".</param>
/// <param name="Kind">"member", "sns" or "guest".</param>
/// <param name="Provider">For SNS accounts: the provider key, e.g. "github".</param>
public sealed record AuthorDto(string Username, string Name, string? AvatarUrl, string Kind = "member", string? Provider = null)
{
    public static AuthorDto Of(string username, string? displayName, Guid? avatarFileId,
        string kind = "local", string? provider = null, string? externalAvatarUrl = null, string? clientIp = null)
    {
        var name = string.IsNullOrWhiteSpace(displayName) ? username : displayName;
        var avatar = avatarFileId is { } f ? EntryService.FileUrl(f)
            : externalAvatarUrl is { } u && u.StartsWith("https://", StringComparison.Ordinal) ? u : null;
        return kind switch
        {
            "guest" => new AuthorDto(username, $"{name}({Http.RequestMeta.Mask(clientIp)})", null, "guest"),
            "external" => new AuthorDto(username, name, avatar, "sns", provider),
            _ => new AuthorDto(username, name, avatar),
        };
    }

    public static AuthorDto Of(Data.EntryRow e) => Of(e.AuthorUsername, e.AuthorDisplayName, e.AuthorAvatarFileId,
        e.AuthorKind, e.AuthorProvider, e.AuthorExternalAvatarUrl, e.ClientIp);
}

public sealed record CategoryRefDto(string Slug, string Name);

/// <summary>A category in the tree. Lists put each category right before its children.</summary>
/// <param name="ParentId">Null for a top-level category.</param>
/// <param name="Position">0-based order among siblings.</param>
/// <param name="Depth">Level in the tree; a top-level category is 1.</param>
/// <param name="PostCount">Listed posts (public or protected) in the category itself.</param>
/// <param name="TotalPostCount">Listed posts in the category and its descendants.</param>
public sealed record CategoryDto(
    long Id, string Slug, string Name, long? ParentId, int Position, int Depth, long PostCount, long TotalPostCount);

public sealed record FileDto(Guid Id, string Name, string ContentType, long Size, bool Encrypted, string Url);

/// <summary>An upload as stored (a converted picture is the stored one): its SHA-256 and, for pictures, the camera's EXIF.</summary>
public sealed record UploadedFileDto(
    Guid Id, string Name, string ContentType, long Size, bool Encrypted, string Url, string Sha256, Bytelog.Api.Files.ExifSummary? Exif);

/// <summary>
/// A reference. Kind "entry": EntryId/RootId/Title of the referenced entry, Label. Kind "web": Authors, Title, Url.
/// Kind "publication": Authors, Date, Title, Publisher, Volume, Issue, PageStart, PageEnd, Doi or Url.
/// </summary>
/// <param name="Unavailable">A referenced entry the viewer may not see (or that is gone).</param>
public sealed record ReferenceDto(
    string Kind, string? EntryId = null, string? RootId = null, string? Label = null, bool Unavailable = false,
    bool Deleted = false, string? Authors = null, string? Title = null, string? Date = null, string? Publisher = null,
    string? Volume = null, string? Issue = null, string? PageStart = null, string? PageEnd = null,
    string? Doi = null, string? Url = null);

/// <summary>Everything the browser needs to decrypt a protected entry. Binary values are base64.</summary>
public sealed record ProtectionDto(string Kdf, string Cipher, int Iterations, string Salt, string Iv, string Ciphertext);

/// <param name="Lang">A post's language ("ko", "en", "ja"), or null. Always null for replies.</param>
/// <param name="TranslateTo">The languages a post asks to be translated into.</param>
/// <param name="Translations">
/// A post's translations: finished ones for everyone; for its author and admins also those waiting or failed.
/// </param>
/// <param name="Format">"text" (plain text body) or "doc" (a post whose body is block-document JSON; protected: inside the ciphertext).</param>
/// <param name="Kind">"post" or "guestbook": the kind of the entry's thread (<see cref="EntryKinds"/>).</param>
/// <param name="DeletedBy">A deleted reply: "author" (its author withdrew it) or "admin"; null for older ones.</param>
/// <param name="Restored">An admin brought the reply back after it was deleted.</param>
public sealed record EntryDto(
    string Id, string? ParentId, string? RootId, int Depth, string Visibility, CategoryRefDto? Category,
    string? Title, string Body, AuthorDto? Author,
    IReadOnlyList<string> Tags, IReadOnlyList<FileDto> Files, IReadOnlyList<ReferenceDto> References,
    ProtectionDto? Protection, bool Deleted, bool CanEdit, bool CanDelete,
    DateTime CreatedAt, DateTime UpdatedAt, int Revision,
    string? Lang = null, IReadOnlyList<string>? TranslateTo = null, IReadOnlyList<TranslationDto>? Translations = null,
    string Format = "text", Docs.ThumbnailDto? Thumbnail = null, string Kind = EntryKinds.Post,
    string? DeletedBy = null, bool Restored = false, DateTime? PublishAt = null);

/// <summary>A guestbook entry and its replies (flat, oldest first; nest them by parentId).</summary>
/// <param name="Locked">
/// A private entry the viewer may not read (only its author and admins may): it shows who wrote it
/// and when, never its body, and no replies.
/// </param>
public sealed record GuestbookItemDto(EntryDto Entry, IReadOnlyList<EntryDto> Replies, bool Locked = false);

/// <param name="Status">"done", "pending" or "failed". Title and body are set only when done.</param>
/// <param name="Error">For failed ones: an error code (e.g. "translate.refused").</param>
/// <param name="Format">The body's format: a document's translation is a document.</param>
public sealed record TranslationDto(string Lang, string? Title, string Body, string Status, string? Error = null, string Format = "text");

/// <param name="Lang">The post's own language, or null.</param>
/// <param name="Translated">Title and excerpt are the translation into the requested language.</param>
/// <param name="Thumbnail">A document post's first image (not for protected posts), for cards.</param>
/// <param name="ReplyCount">Listed replies; null for a protected post unless the viewer is its author or an admin.</param>
public sealed record EntrySummaryDto(
    string Id, string Visibility, CategoryRefDto? Category, string Title, string Excerpt, AuthorDto Author,
    IReadOnlyList<string> Tags, long? ReplyCount, DateTime CreatedAt, DateTime UpdatedAt,
    string? Lang = null, bool Translated = false, string Format = "text", Docs.ThumbnailDto? Thumbnail = null,
    DateTime? PublishAt = null);

/// <summary>A post or reply matching a search. For replies, Title is the thread's title.</summary>
public sealed record SearchHitDto(
    string Id, string? RootId, bool IsReply, string Visibility, CategoryRefDto? Category, string Title,
    string Snippet, AuthorDto Author, IReadOnlyList<string> Tags, DateTime CreatedAt, Docs.ThumbnailDto? Thumbnail = null);

public sealed record BacklinkDto(string Id, string? RootId, string? Title);

/// <param name="Ancestors">Root first; context for a reply opened by its permalink.</param>
/// <param name="Replies">Flat, oldest first; nest them by parentId.</param>
/// <param name="ReplyMustBeProtected">The thread is protected: replies must be encrypted (or private).</param>
/// <param name="ReplyMustBeProtected">The thread's post is protected: replies are encrypted with its key (salt and iterations).</param>
/// <param name="RepliesLocked">
/// The thread's post is protected and the viewer has not shown its access proof: no replies at all.
/// A reply's permalink then answers with its post instead (unless the viewer wrote the reply).
/// </param>
/// <param name="AccessUnset">For the post's author: the post was protected before access proofs and has none yet.</param>
public sealed record ThreadDto(
    EntryDto Entry, IReadOnlyList<EntryDto> Ancestors, IReadOnlyList<EntryDto> Replies,
    IReadOnlyList<BacklinkDto> ReferencedBy, bool ReplyMustBeProtected, bool RepliesLocked = false, bool AccessUnset = false);

public sealed record PageDto<T>(IReadOnlyList<T> Items, int Page, int PageSize, long Total);

public sealed record TagDto(string Name, long Count);

public sealed record CreatedDto(string Id);
