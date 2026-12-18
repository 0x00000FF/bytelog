namespace Bytelog.Api.Entries;

public sealed record AuthorDto(string Username);

public sealed record CategoryRefDto(string Slug, string Name);

/// <param name="PostCount">Listed posts (public or protected) in the category.</param>
public sealed record CategoryDto(string Slug, string Name, int Position, long PostCount);

public sealed record FileDto(Guid Id, string Name, string ContentType, long Size, bool Encrypted, string Url);

/// <param name="Kind">"entry" or "url".</param>
/// <param name="Unavailable">The referenced entry exists but the viewer may not see it (or it is gone).</param>
public sealed record ReferenceDto(
    string Kind, string? Url, string? Label, string? EntryId, string? RootId, string? Title, bool Unavailable, bool Deleted);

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
