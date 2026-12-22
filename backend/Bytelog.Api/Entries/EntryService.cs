using Bytelog.Api.Data;

namespace Bytelog.Api.Entries;

public sealed record Viewer(long? UserId, bool IsAdmin)
{
    public static readonly Viewer Anonymous = new(null, false);
}

/// <summary>
/// Read model for entries. Applies visibility for one viewer:
/// <list type="bullet">
/// <item>public / protected — listed and readable (protected content is ciphertext);</item>
/// <item>unlisted — readable by link, never listed (front page, threads, backlinks);</item>
/// <item>private — a post: its author only; a reply: its author and the post's author.</item>
/// </list>
/// Replies are public or private. In a protected post's thread they are encrypted too.
/// An entry is judged together with its ancestors: a reply inside a private entry the viewer cannot
/// see is invisible, and one inside an unlisted entry is not listed.
/// </summary>
public sealed class EntryService(EntryRepository entries, Translation.TranslationRepository translations,
    Extensions.ExtensionStore extensions)
{
    public const int ExcerptLength = 300;
    public const string Kdf = "PBKDF2-SHA256";
    public const string Cipher = "AES-256-GCM";

    public async Task<PageDto<EntrySummaryDto>> ListAsync(
        int page, int pageSize, string? tag, string? category, long? onlyAuthorId, string? authorName = null, string? lang = null,
        Viewer? viewer = null)
    {
        var (rows, total) = await entries.ListRootsAsync(
            (page - 1) * pageSize, pageSize, ExcerptLength, tag, category, onlyAuthorId, authorName, lang, viewer?.UserId);
        var parts = await entries.GetPartsAsync(rows.Select(r => r.Id).ToList(), includeReferences: false);
        var items = rows.Select(r => new EntrySummaryDto(
            r.PublicId, r.Visibility, CategoryOf(r), r.Title ?? "",
            r.Format == "doc" ? Docs.DocText.Excerpt(r.Body, ExcerptLength) : r.Body, AuthorDto.Of(r),
            parts.Tags[r.Id].Select(t => t.Name).ToList(), ReplyCountFor(r, viewer ?? Viewer.Anonymous), r.CreatedAt, r.UpdatedAt,
            r.Lang, r.Translated, r.Format, Docs.EntryThumbnails.Dto(r), r.PublishAt)).ToList();
        return new PageDto<EntrySummaryDto>(items, page, pageSize, total);
    }

    /// <summary>How many replies a list shows: none for a protected post, except to its author and admins.</summary>
    internal static long? ReplyCountFor(EntryRow post, Viewer viewer) =>
        post.Vis == Visibility.Protected && !viewer.IsAdmin && viewer.UserId != post.AuthorId ? null : post.ReplyCount;

    /// <summary>
    /// Whether a viewer may see the replies under <paramref name="post"/>: always when it is not
    /// protected; for a protected one its author and admins (they manage the thread), and whoever
    /// shows the post's access proof.
    /// </summary>
    internal static bool RepliesOpen(PostAccess post, Viewer viewer, AccessProof? proof) =>
        !post.Protected || viewer.IsAdmin || viewer.UserId == post.AuthorId || (proof?.Verify(post.AccessHash) ?? false);

    /// <summary>
    /// What a viewer without the access proof is shown of a protected thread: a reply's permalink
    /// shows the post instead (with no trace of the reply), unless the viewer wrote the reply.
    /// </summary>
    internal static (EntryRow Entry, IReadOnlyList<EntryRow> Ancestors) LockedView(
        EntryRow entry, IReadOnlyList<EntryRow> ancestors, Viewer viewer) =>
        entry.ParentId is not null && entry.AuthorId != viewer.UserId ? (ancestors[0], []) : (entry, ancestors);

    /// <summary>Whether a reply under the entry <paramref name="parentPublicId"/> may be written by this viewer.</summary>
    public async Task<bool> MayReplyAsync(string parentPublicId, Viewer viewer, AccessProof? proof) =>
        await entries.GetPostAccessAsync(parentPublicId) is not { } post || RepliesOpen(post, viewer, proof);

    public const int MaxSearchTerms = 5;
    public const int MaxSearchTermLength = 50;
    /// <summary>Search looks at this many newest matches; pages are cut from them.</summary>
    public const int MaxSearchCandidates = 500;

    /// <summary>Whitespace-separated terms; an entry must contain all of them.</summary>
    public static IReadOnlyList<string> SearchTerms(string? q) =>
        Text.PlainText.Normalize(q, singleLine: true)
            .Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(t => t.Length > MaxSearchTermLength ? t[..MaxSearchTermLength] : t)
            .DistinctBy(t => t.ToLowerInvariant())
            .Take(MaxSearchTerms)
            .ToList();

    /// <summary>
    /// Searches what is listed: public and protected entries whose thread contains nothing unlisted
    /// or private. Protected entries match on their plain title, tags and category only.
    /// </summary>
    public async Task<PageDto<SearchHitDto>> SearchAsync(string? q, int page, int pageSize)
    {
        var terms = SearchTerms(q);
        if (terms.Count == 0) return new PageDto<SearchHitDto>([], page, pageSize, 0);

        var candidates = await entries.SearchAsync(terms, MaxSearchCandidates);
        var access = await entries.GetChainAccessAsync(candidates.Select(c => c.Id).ToList(), viewerId: null);
        var listed = candidates
            .Where(c => access.GetValueOrDefault(c.Id, ChainAccess.Missing) is { PrivateBlocked: false, Unlisted: false })
            .ToList();

        var pageRows = listed.Skip((page - 1) * pageSize).Take(pageSize).ToList();
        var parts = await entries.GetPartsAsync(pageRows.Select(r => r.Id).ToList(), includeReferences: false);
        var hits = pageRows.Select(r => new SearchHitDto(
            r.PublicId, r.RootPublicId, r.ParentId is not null, r.Visibility, CategoryOf(r),
            r.Title ?? r.RootTitle ?? "", r.Body, AuthorDto.Of(r),
            parts.Tags[r.Id].Select(t => t.Name).ToList(), r.CreatedAt, r.ParentId is null ? Docs.EntryThumbnails.Dto(r) : null)).ToList();
        return new PageDto<SearchHitDto>(hits, page, pageSize, listed.Count);
    }

    public async Task<IReadOnlyList<TagDto>> ListTagsAsync() =>
        (await entries.ListTagsAsync()).Select(t => new TagDto(t.Name, t.Count)).ToList();

    /// <summary>
    /// An entry by permalink with its visible subtree, or null when it does not exist for this viewer.
    /// In a protected post's thread a viewer without the access proof (see <see cref="RepliesOpen"/>)
    /// gets no replies, and a reply's permalink shows its post instead, unless the viewer wrote it.
    /// </summary>
    public async Task<ThreadDto?> GetThreadAsync(string publicId, Viewer viewer, AccessProof? proof = null)
    {
        if (!PublicId.IsValid(publicId)) return null;
        var entry = await entries.GetAsync(publicId);
        if (entry is null) return null;

        var access = (await entries.GetChainAccessAsync([entry.Id], viewer.UserId, viewerIsAdmin: viewer.IsAdmin))
            .GetValueOrDefault(entry.Id, ChainAccess.Missing);
        if (access.PrivateBlocked) return null;

        var ancestors = await entries.GetAncestorsAsync(entry.Id);
        var postAuthorId = ancestors.Count > 0 ? ancestors[0].AuthorId : entry.AuthorId;

        var open = true;
        var accessUnset = false;
        if (access.InProtectedThread && await entries.GetPostAccessAsync(entry.PublicId) is { } post)
        {
            open = RepliesOpen(post, viewer, proof);
            accessUnset = viewer.UserId == post.AuthorId && post.AccessHash is null;
            if (!open) (entry, ancestors) = LockedView(entry, ancestors, viewer);
        }
        var replies = open
            ? Prune(entry, await entries.GetDescendantsAsync(entry.Id), viewer, postAuthorId, adminSeesPrivate: entry.IsGuestbook && viewer.IsAdmin)
            : [];

        var all = ancestors.Append(entry).Concat(replies).ToList();
        var parts = await entries.GetPartsAsync(all.Where(e => !e.IsDeleted).Select(e => e.Id).ToList());

        var targetIds = parts.References.SelectMany(g => g).Where(r => r.TargetId is not null).Select(r => r.TargetId!.Value).ToList();
        var targetAccess = await entries.GetChainAccessAsync(targetIds, viewer.UserId);

        var posts = all.Where(e => e.ParentId is null && !e.IsDeleted && e.Ciphertext is null).Select(e => e.Id).ToList();
        var translated = await translations.ForEntriesAsync(posts);

        var backlinkRows = await entries.GetBacklinksAsync(entry.Id);
        var backlinkAccess = await entries.GetChainAccessAsync(backlinkRows.Select(b => b.Id).ToList(), viewer.UserId);
        var backlinks = backlinkRows
            .Where(b => backlinkAccess.GetValueOrDefault(b.Id, ChainAccess.Missing) is { PrivateBlocked: false, Unlisted: false })
            .Select(b => new BacklinkDto(b.PublicId, b.RootPublicId, b.Title ?? b.RootTitle))
            .ToList();

        var budget = Extensions.SchemaBudget.ForDocument();
        Task<EntryDto> Map(EntryRow e) => MarkPluginsAsync(ToDto(e, parts, targetAccess, viewer, translated), budget);
        var mapped = new List<EntryDto>();
        foreach (var e in ancestors.Append(entry).Concat(replies)) mapped.Add(await Map(e));
        return new ThreadDto(
            mapped[ancestors.Count], mapped.Take(ancestors.Count).ToList(), mapped.Skip(ancestors.Count + 1).ToList(), backlinks,
            access.InProtectedThread, RepliesLocked: !open, AccessUnset: accessUnset);
    }

    /// <summary>
    /// Keeps the replies a viewer may see in a thread. A reply is listed when it is public, or the
    /// viewer wrote it, or it is private and the viewer wrote the post (or, in a guestbook thread,
    /// is an admin: <paramref name="adminSeesPrivate"/>); anything else hides its whole subtree.
    /// A reply its author deleted stays as a mark in its place; other tombstones only when something
    /// below them is shown.
    /// </summary>
    internal static List<EntryRow> Prune(
        EntryRow root, IReadOnlyList<EntryRow> descendants, Viewer viewer, long postAuthorId, bool adminSeesPrivate = false)
    {
        var children = descendants.ToLookup(d => d.ParentId);
        var keep = new HashSet<long>();

        bool Visit(EntryRow node)
        {
            var anyChild = false;
            foreach (var c in children[node.Id])
            {
                var listed = c.Vis is Visibility.Public or Visibility.Protected || c.AuthorId == viewer.UserId
                    || (c.Vis == Visibility.Private && (viewer.UserId == postAuthorId || adminSeesPrivate));
                if (listed && Visit(c)) anyChild = true;
            }
            var shown = !node.IsDeleted || anyChild || node.DeletedBy == "author";
            if (shown) keep.Add(node.Id);
            return shown;
        }

        Visit(root);
        return descendants.Where(d => keep.Contains(d.Id)).ToList();
    }

    /// <summary>
    /// A deleted reply for an admin: its kept content (unless it is a private reply the admin may not
    /// read), who deleted it and when. Null when it is not a deleted reply, or its post is gone.
    /// </summary>
    public async Task<Admin.DeletedEntryDto?> GetDeletedAsync(string publicId, Viewer admin)
    {
        if (!admin.IsAdmin || !PublicId.IsValid(publicId)) return null;
        var e = await entries.GetAsync(publicId);
        if (e is not { IsDeleted: true, ParentId: not null } || e.RootPublicId is null) return null;
        if (await entries.GetAsync(e.RootPublicId) is not { IsDeleted: false }) return null;
        var info = await entries.GetDeletionAsync(e.Id);
        if (info is null) return null;
        // The post is live, so a block here means a private reply this admin could not read before either.
        var hidden = (await entries.GetChainAccessAsync([e.Id], admin.UserId, viewerIsAdmin: true))
            .GetValueOrDefault(e.Id, ChainAccess.Missing).PrivateBlocked;
        var parts = await entries.GetPartsAsync([e.Id]);
        var targets = parts.References.SelectMany(g => g).Where(r => r.TargetId is not null).Select(r => r.TargetId!.Value).ToList();
        var targetAccess = await entries.GetChainAccessAsync(targets, admin.UserId);
        var dto = ToDto(e, parts, targetAccess, admin, Array.Empty<Translation.TranslationRow>().ToLookup(t => 0L), showDeleted: true)
            with { Deleted = true, CanEdit = false, CanDelete = false, DeletedBy = e.DeletedBy };
        if (hidden) dto = dto with { Title = null, Body = "", Files = [], References = [], Protection = null };
        else dto = await MarkPluginsAsync(dto, Extensions.SchemaBudget.ForDocument());
        return new Admin.DeletedEntryDto(dto, info.AuthorEmail, info.DeletedAt, info.DeletedBy, info.ByName,
            Restorable: info.DeletedBy is not null, Hidden: hidden);
    }

    /// <summary>
    /// A document body (and its translations) as read: plugin blocks whose data no longer fits the
    /// installed plugin are marked stale (<see cref="Extensions.PluginDocMarker"/>). Protected bodies are
    /// ciphertext the server cannot read; nothing without a plugin block costs anything.
    /// </summary>
    private async Task<EntryDto> MarkPluginsAsync(EntryDto d, Extensions.SchemaBudget budget)
    {
        if (d.Protection is not null || d.Deleted && d.Body.Length == 0) return d;
        var body = d.Format == Docs.BodyFormats.Doc ? await Extensions.PluginDocMarker.MarkAsync(extensions, d.Body, budget) : d.Body;
        var translations = d.Translations;
        if (translations is { Count: > 0 } && translations.Any(t => t.Format == Docs.BodyFormats.Doc && Extensions.PluginDocMarker.MayHavePlugins(t.Body)))
        {
            var marked = new List<TranslationDto>();
            foreach (var t in translations)
                marked.Add(t.Format == Docs.BodyFormats.Doc ? t with { Body = await Extensions.PluginDocMarker.MarkAsync(extensions, t.Body, budget) } : t);
            translations = marked;
        }
        return ReferenceEquals(body, d.Body) && ReferenceEquals(translations, d.Translations) ? d : d with { Body = body, Translations = translations };
    }

    private static EntryDto ToDto(
        EntryRow e, EntryParts parts, IReadOnlyDictionary<long, ChainAccess> targetAccess, Viewer viewer,
        ILookup<long, Translation.TranslationRow> translated, bool showDeleted = false)
    {
        var mine = viewer.UserId == e.AuthorId;
        if (e.IsDeleted && !showDeleted)
        {
            return new EntryDto(e.PublicId, e.ParentPublicId, e.RootPublicId, e.Depth, e.Visibility, null,
                null, "", null, [], [], [], null, Deleted: true, CanEdit: false, CanDelete: false, e.CreatedAt, e.UpdatedAt, e.Revision,
                Kind: e.Kind, DeletedBy: e.DeletedBy);
        }

        var isProtected = e.Ciphertext is not null;
        var protection = isProtected
            ? new ProtectionDto(Kdf, Cipher, e.KdfIterations!.Value, Convert.ToBase64String(e.KdfSalt!),
                Convert.ToBase64String(e.CipherIv!), Convert.ToBase64String(e.Ciphertext!))
            : null;

        // Files of a protected entry are listed inside its ciphertext (with their real names).
        var files = isProtected
            ? []
            : parts.Files[e.Id].Select(f => new FileDto(f.Id, f.FileName, f.ContentType, f.SizeBytes, f.Encrypted, FileUrl(f.Id))).ToList();

        var refs = parts.References[e.Id].Select(r =>
        {
            if (r.Kind != ReferenceKinds.Entry)
                return new ReferenceDto(r.Kind, Authors: r.Authors, Title: r.Title, Date: r.Published, Publisher: r.Publisher,
                    Volume: r.Volume, Issue: r.Issue, PageStart: r.PageStart, PageEnd: r.PageEnd, Doi: r.Doi, Url: r.Url);
            var visible = r.TargetId is { } tid && !targetAccess.GetValueOrDefault(tid, ChainAccess.Missing).PrivateBlocked;
            return visible && !r.TargetDeleted
                ? new ReferenceDto(ReferenceKinds.Entry, r.TargetPublicId, r.TargetRootPublicId, r.Label,
                    Title: r.TargetTitle ?? r.TargetRootTitle)
                : new ReferenceDto(ReferenceKinds.Entry, Label: r.Label, Unavailable: true, Deleted: r.TargetDeleted);
        }).ToList();

        return new EntryDto(
            e.PublicId, e.ParentPublicId, e.RootPublicId, e.Depth, e.Visibility, CategoryOf(e),
            e.Title, e.Body, AuthorDto.Of(e),
            parts.Tags[e.Id].Select(t => t.Name).ToList(), files, refs, protection,
            Deleted: false, CanEdit: mine, CanDelete: mine || viewer.IsAdmin, e.CreatedAt, e.UpdatedAt, e.Revision,
            e.ParentId is null ? e.Lang : null, e.ParentId is null ? e.TranslateTo : null,
            e.ParentId is null ? TranslationsFor(e, translated[e.Id], viewer) : null, e.Format,
            e.IsGuestbook ? null : Docs.EntryThumbnails.Dto(e), e.Kind, Restored: e.RestoredAt is not null, PublishAt: e.PublishAt);
    }

    /// <summary>
    /// A page of the guestbook, newest first, each entry with the replies this viewer may see. A
    /// private entry shows to its author and admins; anyone else gets it locked (who and when only).
    /// </summary>
    public async Task<PageDto<GuestbookItemDto>> ListGuestbookAsync(int page, int pageSize, Viewer viewer)
    {
        var (roots, total) = await entries.ListGuestbookAsync((page - 1) * pageSize, pageSize);
        var below = (await entries.GetThreadEntriesAsync(roots.Select(r => r.Id).ToList())).ToLookup(x => x.RootId);
        var items = new List<(EntryRow Root, List<EntryRow> Replies, bool Locked)>();
        foreach (var root in roots)
        {
            var mayRead = root.Vis != Visibility.Private || root.AuthorId == viewer.UserId || viewer.IsAdmin;
            if (!mayRead) { items.Add((root, [], true)); continue; }
            items.Add((root, Prune(root, below[root.Id].ToList(), viewer, root.AuthorId, adminSeesPrivate: viewer.IsAdmin), false));
        }

        var shown = items.Where(i => !i.Locked).SelectMany(i => i.Replies.Prepend(i.Root)).Where(e => !e.IsDeleted).Select(e => e.Id).ToList();
        var parts = await entries.GetPartsAsync(shown, includeReferences: false);
        var none = new Dictionary<long, ChainAccess>();
        var noTranslations = Array.Empty<Translation.TranslationRow>().ToLookup(t => 0L);
        var budget = Extensions.SchemaBudget.ForDocument();
        Task<EntryDto> Map(EntryRow e) => MarkPluginsAsync(ToDto(e, parts, none, viewer, noTranslations), budget);
        var list = new List<GuestbookItemDto>();
        foreach (var i in items)
        {
            if (i.Locked) { list.Add(new GuestbookItemDto(LockedDto(i.Root), [], Locked: true)); continue; }
            var replies = new List<EntryDto>();
            foreach (var r in i.Replies) replies.Add(await Map(r));
            list.Add(new GuestbookItemDto(await Map(i.Root), replies));
        }
        return new PageDto<GuestbookItemDto>(list, page, pageSize, total);
    }

    /// <summary>A private guestbook entry as someone who may not read it sees it: who wrote it and when.</summary>
    private static EntryDto LockedDto(EntryRow e) => new(
        e.PublicId, null, null, 0, e.Visibility, null, null, "", AuthorDto.Of(e), [], [], [], null,
        Deleted: false, CanEdit: false, CanDelete: false, e.CreatedAt, e.CreatedAt, 0, Format: e.Format, Kind: e.Kind);

    /// <summary>Finished translations for everyone; the post's author and admins also see the rest. None for protected posts.</summary>
    internal static IReadOnlyList<TranslationDto> TranslationsFor(EntryRow post, IEnumerable<Translation.TranslationRow> rows, Viewer viewer)
    {
        if (post.Ciphertext is not null) return [];
        var all = viewer.IsAdmin || viewer.UserId == post.AuthorId;
        return rows
            .Where(t => all || t.Status == Translation.TranslationStatus.Done)
            .Select(t => t.Status == Translation.TranslationStatus.Done
                ? new TranslationDto(t.Lang, t.Title, t.Body, t.Status, Format: t.Format)
                : new TranslationDto(t.Lang, null, "", t.Status, t.Status == Translation.TranslationStatus.Failed ? t.Error : null))
            .ToList();
    }

    public static string FileUrl(Guid id) => $"/api/files/{id}";

    private static CategoryRefDto? CategoryOf(EntryRow e) =>
        e.CategorySlug is null ? null : new CategoryRefDto(e.CategorySlug, e.CategoryName ?? e.CategorySlug);
}
