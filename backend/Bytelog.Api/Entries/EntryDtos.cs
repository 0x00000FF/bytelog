namespace Bytelog.Api.Entries;

/// <param name="Name">What to show: the display name, or the username when there is none.</param>
public sealed record AuthorDto(string Username, string Name, string? AvatarUrl)
{
    public static AuthorDto Of(string username, string? displayName, Guid? avatarFileId) =>
        new(username, string.IsNullOrWhiteSpace(displayName) ? username : displayName,
            avatarFileId is { } f ? EntryService.FileUrl(f) : null);
}

public sealed record CategoryRefDto(string Slug, string Name);

/// <param name="PostCount">Listed posts (public or protected) in the category.</param>
public sealed record CategoryDto(string Slug, string Name, int Position, long PostCount);

public sealed record FileDto(Guid Id, string Name, string ContentType, long Size, bool Encrypted, string Url);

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

public sealed record EntryDto(
    string Id, string? ParentId, string? RootId, int Depth, string Visibility, CategoryRefDto? Category,
    string? Title, string Body, AuthorDto? Author,
    IReadOnlyList<string> Tags, IReadOnlyList<FileDto> Files, IReadOnlyList<ReferenceDto> References,
    ProtectionDto? Protection, bool Deleted, bool CanEdit, bool CanDelete,
    DateTime CreatedAt, DateTime UpdatedAt);

public sealed record EntrySummaryDto(
    string Id, string Visibility, CategoryRefDto? Category, string Title, string Excerpt, AuthorDto Author,
    IReadOnlyList<string> Tags, long ReplyCount, DateTime CreatedAt, DateTime UpdatedAt);

/// <summary>A post or reply matching a search. For replies, Title is the thread's title.</summary>
public sealed record SearchHitDto(
    string Id, string? RootId, bool IsReply, string Visibility, CategoryRefDto? Category, string Title,
    string Snippet, AuthorDto Author, IReadOnlyList<string> Tags, DateTime CreatedAt);

public sealed record BacklinkDto(string Id, string? RootId, string? Title);

/// <param name="Ancestors">Root first; context for a reply opened by its permalink.</param>
/// <param name="Replies">Flat, oldest first; nest them by parentId.</param>
/// <param name="ReplyMustBeProtected">The thread is protected: replies must be encrypted (or private).</param>
public sealed record ThreadDto(
    EntryDto Entry, IReadOnlyList<EntryDto> Ancestors, IReadOnlyList<EntryDto> Replies,
    IReadOnlyList<BacklinkDto> ReferencedBy, bool ReplyMustBeProtected);

public sealed record PageDto<T>(IReadOnlyList<T> Items, int Page, int PageSize, long Total);

public sealed record TagDto(string Name, long Count);

public sealed record CreatedDto(string Id);
