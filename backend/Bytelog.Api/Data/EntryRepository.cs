using System.Data;
using Bytelog.Api.Entries;
using Bytelog.Api.Http;
using Bytelog.Api.Revisions;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Data;

public sealed class EntryRow
{
    public long Id { get; init; }
    public string PublicId { get; init; } = "";
    public long? ParentId { get; init; }
    public string? ParentPublicId { get; init; }
    public long? RootId { get; init; }
    public string? RootPublicId { get; init; }
    public string? RootTitle { get; init; }
    public int Depth { get; init; }
    public long AuthorId { get; init; }
    public string AuthorUsername { get; init; } = "";
    public string? AuthorDisplayName { get; init; }
    public Guid? AuthorAvatarFileId { get; init; }
    public string AuthorKind { get; init; } = "local";
    public string? AuthorProvider { get; init; }
    public string? AuthorExternalAvatarUrl { get; init; }
    /// <summary>The address the entry was created from (text form).</summary>
    public string? ClientIp { get; init; }
    public string Visibility { get; init; } = "public";
    /// <summary>"post" or "guestbook" (<see cref="EntryKinds"/>): what the entry's thread is.</summary>
    public string Kind { get; init; } = EntryKinds.Post;
    public string? CategorySlug { get; init; }
    public string? CategoryName { get; init; }
    public string? Title { get; init; }
    public string Body { get; init; } = "";
    /// <summary>"text" or "doc" (a post whose body is a block document; see <see cref="Docs.DocRules"/>).</summary>
    public string Format { get; init; } = Docs.BodyFormats.Text;
    /// <summary>A document post's thumbnail (entry_thumbnails), when it has one.</summary>
    public int? ThumbVersion { get; init; }
    public int? ThumbWidth { get; init; }
    public int? ThumbHeight { get; init; }
    public string? ThumbAlt { get; init; }
    public bool? ThumbVideo { get; init; }
    public string? ThumbShape { get; init; }
    public int? ThumbImages { get; init; }
    public int? KdfIterations { get; init; }
    public byte[]? KdfSalt { get; init; }
    public byte[]? CipherIv { get; init; }
    public byte[]? Ciphertext { get; init; }
    public int Revision { get; init; }
    /// <summary>A post's language, or null (replies, and posts from before languages were recorded).</summary>
    public string? Lang { get; init; }
    public string[] TranslateTo { get; init; } = [];
    /// <summary>In lists: the title and excerpt are the translation into the requested language.</summary>
    public bool Translated { get; init; }
    public DateTime CreatedAt { get; init; }
    public DateTime UpdatedAt { get; init; }
    public DateTime? DeletedAt { get; init; }
    /// <summary>
    /// A deleted reply: "author" (its author withdrew it: a mark stays in its place) or "admin". Either
    /// way its content is kept for admins. Null for posts and for replies deleted before this was kept.
    /// </summary>
    public string? DeletedBy { get; init; }
    /// <summary>An admin brought the reply back after it was deleted (the last time).</summary>
    public DateTime? RestoredAt { get; init; }
    /// <summary>A private post scheduled to go public at this time.</summary>
    public DateTime? PublishAt { get; init; }
    public long ReplyCount { get; init; }

    public Visibility Vis => VisibilityNames.FromDb(Visibility);
    public bool IsDeleted => DeletedAt is not null;
    public bool IsGuestbook => Kind == EntryKinds.Guestbook;
}

public sealed class EntryTagRow
{
    public long EntryId { get; init; }
    public string Name { get; init; } = "";
}

public sealed class EntryFileRow
{
    public long EntryId { get; init; }
    public Guid Id { get; init; }
    public string FileName { get; init; } = "";
    public string ContentType { get; init; } = "";
    public long SizeBytes { get; init; }
    public bool Encrypted { get; init; }
}

public sealed class EntryReferenceRow
{
    public long EntryId { get; init; }
    public int Position { get; init; }
    public string Kind { get; init; } = "";
    public string? Url { get; init; }
    public string? Label { get; init; }
    public string? Authors { get; init; }
    public string? Title { get; init; }
    public string? Published { get; init; }
    public string? Publisher { get; init; }
    public string? Volume { get; init; }
    public string? Issue { get; init; }
    public string? PageStart { get; init; }
    public string? PageEnd { get; init; }
    public string? Doi { get; init; }
    public long? TargetId { get; init; }
    public string? TargetPublicId { get; init; }
    public string? TargetRootPublicId { get; init; }
    public string? TargetTitle { get; init; }
    public string? TargetRootTitle { get; init; }
    public bool TargetDeleted { get; init; }
}

public sealed class BacklinkRow
{
    public long Id { get; init; }
    public string PublicId { get; init; } = "";
    public string? RootPublicId { get; init; }
    public string? Title { get; init; }
    public string? RootTitle { get; init; }
    public DateTime CreatedAt { get; init; }
}

/// <summary>
/// What a viewer may do with an entry, given the entry and all of its ancestors.
/// </summary>
/// <param name="PrivateBlocked">
/// Some entry on the chain is private and hidden from the viewer: a private post shows only to its
/// author, a private reply to its author and the post's author. The entry is invisible.
/// </param>
/// <param name="Unlisted">Some entry on the chain is unlisted and not the viewer's: reachable by link only, never listed.</param>
/// <param name="InProtectedThread">The thread's post is protected: every reply in it is encrypted with the post's key.</param>
public sealed record ChainAccess(bool PrivateBlocked, bool Unlisted, bool InProtectedThread)
{
    public static readonly ChainAccess Missing = new(true, true, false);
}

/// <summary>The post of an entry's thread, as far as reading its replies goes.</summary>
/// <param name="Protected">The post is protected (its replies are encrypted, and need an access proof to be listed).</param>
/// <param name="AccessHash">SHA-256 of the post's access token; null for posts protected before proofs existed.</param>
public sealed record PostAccess(long PostId, bool Protected, long AuthorId, byte[]? AccessHash);

/// <summary>Tags, files and references for a set of entries, keyed by internal entry id.</summary>
public sealed record EntryParts(
    ILookup<long, EntryTagRow> Tags, ILookup<long, EntryFileRow> Files, ILookup<long, EntryReferenceRow> References);

public enum EntryWriteStatus
{
    Ok, NotFound, ParentNotFound,
    /// <summary>A reply in a protected post's thread is not encrypted with the post's key.</summary>
    ProtectedThread,
    /// <summary>A reply outside a protected thread is encrypted.</summary>
    UnprotectedThread,
    /// <summary>The post's protection changes but not every live reply comes along re-encoded.</summary>
    RepliesMustFollow,
    /// <summary>A reply rewrite is not for a reply of this post, changes its visibility, or is not expected.</summary>
    InvalidReplyRewrite,
    /// <summary>A reply changed after the client read it.</summary>
    ReplyConflict,
    InvalidFiles, InvalidReferences, InvalidCategory,
    /// <summary>Restoring: the reply is not deleted, or kept nothing to bring back, or its thread is gone.</summary>
    NotRestorable,
    /// <summary>Restoring: the thread's protection changed since the reply was deleted (it can't be read under the new key).</summary>
    RestoreStale,
    /// <summary>The content was checked as a post but the thread is a guestbook entry's, or the other way round.</summary>
    KindMismatch,
}

/// <summary>A deleted reply's deletion, for admins.</summary>
/// <param name="DeletedBy">"author" or "admin"; null for a reply deleted before its content was kept.</param>
public sealed record DeletionInfo(DateTime DeletedAt, string? DeletedBy, string? ByUsername, string? ByName, string? AuthorEmail);

/// <summary>A reply re-encoded by the post's author when the post's protection changes.</summary>
public sealed record ReplyRewrite(string PublicId, int Revision, EntryDraft Draft);

/// <summary>
/// Data access for entries. Top-level posts and replies share one table and one code path;
/// an entry and its tags, files and references are always written in one transaction.
/// Only public ids leave this class in DTOs; internal ids are for joins.
/// </summary>
public sealed class EntryRepository(NpgsqlDataSource db, Translation.TranslationQueue translations, Files.FilePurger purger)
{
    private const string EntryColumns = """
        e.id, e.public_id, e.parent_id, p.public_id AS parent_public_id, e.root_id, r.public_id AS root_public_id,
        r.title AS root_title, e.depth, e.author_id, u.username AS author_username, u.display_name AS author_display_name, u.avatar_file_id AS author_avatar_file_id,
        u.kind AS author_kind, u.provider AS author_provider, u.external_avatar_url AS author_external_avatar_url,
        host(e.client_ip) AS client_ip, e.visibility, e.kind,
        c.slug AS category_slug, c.name AS category_name, e.title, e.body, e.format,
        e.kdf_iterations, e.kdf_salt, e.cipher_iv, e.ciphertext, e.revision, e.lang, e.translate_to,
        e.created_at, e.updated_at, e.deleted_at, e.deleted_by, e.restored_at, e.publish_at,
        th.version AS thumb_version, th.width AS thumb_width, th.height AS thumb_height, th.alt AS thumb_alt, th.video AS thumb_video, th.shape AS thumb_shape, th.images AS thumb_images
        """;

    private const string EntryJoins = """
        JOIN users u ON u.id = e.author_id
        LEFT JOIN entries p ON p.id = e.parent_id
        LEFT JOIN entries r ON r.id = e.root_id
        LEFT JOIN categories c ON c.id = e.category_id
        LEFT JOIN entry_thumbnails th ON th.entry_id = e.id
        """;

    // ---- reads ------------------------------------------------------------------------------

    /// <summary>
    /// Top-level entries, newest first, with a body excerpt and the number of listed replies.
    /// Without <paramref name="authorId"/>: the public lists (public and protected), plus the
    /// <paramref name="viewerId"/>'s own posts of every visibility (private and unlisted ones are
    /// theirs to find). With it: that author's own entries of every visibility.
    /// With <paramref name="lang"/>: a post with a finished translation into it shows that title and excerpt.
    /// A <paramref name="category"/> takes in the posts of its descendants too.
    /// </summary>
    public async Task<(IReadOnlyList<EntryRow> Items, long Total)> ListRootsAsync(
        int offset, int limit, int excerptLength, string? tag, string? category, long? authorId, string? authorName = null,
        string? lang = null, long? viewerId = null)
    {
        await using var conn = await db.OpenConnectionAsync();
        const string filter = """
            e.parent_id IS NULL AND e.deleted_at IS NULL AND e.kind = 'post'
            AND (CASE WHEN @authorId::bigint IS NULL
                      THEN e.visibility IN ('public', 'protected') OR e.author_id = @viewerId::bigint
                      ELSE e.author_id = @authorId::bigint END)
            AND (@tag::text IS NULL OR EXISTS (
                SELECT 1 FROM entry_tags et JOIN tags t ON t.id = et.tag_id
                WHERE et.entry_id = e.id AND t.name = @tag::text))
            AND (@category::text IS NULL OR e.category_id IN (
                WITH RECURSIVE sub AS (
                    SELECT id FROM categories WHERE slug = @category::text
                    UNION ALL
                    SELECT c.id FROM categories c JOIN sub ON c.parent_id = sub.id)
                SELECT id FROM sub))
            AND (@authorName::text IS NULL OR e.author_id = (SELECT id FROM users WHERE lower(username) = lower(@authorName::text)))
            """;
        var args = new { offset, limit, excerptLength, tag, category, authorId, authorName, lang, viewerId };
        var items = await conn.QueryAsync<EntryRow>($"""
            SELECT e.id, e.public_id, e.depth, e.author_id, u.username AS author_username, u.display_name AS author_display_name, u.avatar_file_id AS author_avatar_file_id,
                   u.kind AS author_kind, u.provider AS author_provider, u.external_avatar_url AS author_external_avatar_url,
                   host(e.client_ip) AS client_ip, e.visibility,
                   c.slug AS category_slug, c.name AS category_name,
                   coalesce(tr.title, e.title) AS title,
                   -- A document comes whole (its excerpt is its prose, cut by the service); text, cut here.
                   CASE WHEN e.format = 'doc' THEN coalesce(tr.body, e.body)
                        ELSE left(coalesce(tr.body_text, tr.body, e.body_text, e.body), @excerptLength) END AS body, e.format,
                   e.lang, tr.entry_id IS NOT NULL AS translated, e.created_at, e.updated_at, e.publish_at,
                   th.version AS thumb_version, th.width AS thumb_width, th.height AS thumb_height, th.alt AS thumb_alt, th.video AS thumb_video, th.shape AS thumb_shape, th.images AS thumb_images,
                   (SELECT count(*) FROM entries c
                    WHERE c.root_id = e.id AND c.deleted_at IS NULL AND c.visibility IN ('public', 'protected')) AS reply_count
            FROM entries e
            JOIN users u ON u.id = e.author_id
            LEFT JOIN categories c ON c.id = e.category_id
            LEFT JOIN entry_thumbnails th ON th.entry_id = e.id
            LEFT JOIN entry_translations tr ON tr.entry_id = e.id AND tr.lang = @lang::text AND tr.status = 'done'
                                           AND e.ciphertext IS NULL
            WHERE {filter}
            ORDER BY e.created_at DESC, e.id DESC
            OFFSET @offset LIMIT @limit
            """, args);
        var total = await conn.ExecuteScalarAsync<long>($"SELECT count(*) FROM entries e WHERE {filter}", args);
        return (items.AsList(), total);
    }

    public async Task<EntryRow?> GetAsync(string publicId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<EntryRow>(
            $"SELECT {EntryColumns} FROM entries e {EntryJoins} WHERE e.public_id = @publicId", new { publicId });
    }

    /// <summary>The kind of an entry's thread (<see cref="EntryKinds"/>), or null when there is no such entry.</summary>
    public async Task<string?> GetKindAsync(string publicId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<string?>("SELECT kind FROM entries WHERE public_id = @publicId", new { publicId });
    }

    /// <summary>The body formats of entries, by public id (those that exist).</summary>
    public async Task<Dictionary<string, string>> GetFormatsAsync(IReadOnlyCollection<string> publicIds)
    {
        if (publicIds.Count == 0) return [];
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<(string PublicId, string Format)>(
            "SELECT public_id, format FROM entries WHERE public_id = ANY(@ids)", new { ids = publicIds.Distinct().ToArray() });
        return rows.ToDictionary(r => r.PublicId, r => r.Format, StringComparer.Ordinal);
    }

    /// <summary>Ancestors of an entry, root first.</summary>
    public async Task<IReadOnlyList<EntryRow>> GetAncestorsAsync(long id)
    {
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<EntryRow>($"""
            WITH RECURSIVE up AS (
                SELECT parent_id AS id, 1 AS lvl FROM entries WHERE id = @id AND parent_id IS NOT NULL
                UNION ALL
                SELECT x.parent_id, up.lvl + 1 FROM entries x JOIN up ON x.id = up.id WHERE x.parent_id IS NOT NULL
            )
            SELECT {EntryColumns}
            FROM up JOIN entries e ON e.id = up.id {EntryJoins}
            ORDER BY up.lvl DESC
            """, new { id });
        return rows.AsList();
    }

    /// <summary>All descendants of an entry (any depth), oldest first, tombstones included.</summary>
    public async Task<IReadOnlyList<EntryRow>> GetDescendantsAsync(long id)
    {
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<EntryRow>($"""
            WITH RECURSIVE tree AS (
                SELECT id FROM entries WHERE parent_id = @id
                UNION ALL
                SELECT c.id FROM entries c JOIN tree t ON c.parent_id = t.id
            )
            SELECT {EntryColumns}
            FROM tree t JOIN entries e ON e.id = t.id {EntryJoins}
            ORDER BY e.created_at, e.id
            """, new { id });
        return rows.AsList();
    }

    /// <summary>
    /// The guestbook's live entries, newest first (a deleted one takes its thread with it, like a post).
    /// Visibility is the caller's to apply.
    /// </summary>
    public async Task<(IReadOnlyList<EntryRow> Items, long Total)> ListGuestbookAsync(int offset, int limit)
    {
        const string filter = "e.kind = 'guestbook' AND e.parent_id IS NULL AND e.deleted_at IS NULL";
        await using var conn = await db.OpenConnectionAsync();
        var items = await conn.QueryAsync<EntryRow>($"""
            SELECT {EntryColumns} FROM entries e {EntryJoins}
            WHERE {filter}
            ORDER BY e.created_at DESC, e.id DESC
            OFFSET @offset LIMIT @limit
            """, new { offset, limit });
        var total = await conn.ExecuteScalarAsync<long>($"SELECT count(*) FROM entries e WHERE {filter}");
        return (items.AsList(), total);
    }

    /// <summary>Every entry under the given posts (any depth), oldest first, tombstones included.</summary>
    public async Task<IReadOnlyList<EntryRow>> GetThreadEntriesAsync(IReadOnlyCollection<long> rootIds)
    {
        var ids = rootIds.Distinct().ToArray();
        if (ids.Length == 0) return [];
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<EntryRow>($"""
            SELECT {EntryColumns} FROM entries e {EntryJoins}
            WHERE e.root_id = ANY(@ids)
            ORDER BY e.created_at, e.id
            """, new { ids });
        return rows.AsList();
    }

    /// <summary>
    /// Evaluates each entry together with its ancestors for <paramref name="viewerId"/> (null = anonymous).
    /// <paramref name="viewerIsAdmin"/>: admins also see the private entries of guestbook threads.
    /// </summary>
    public async Task<IReadOnlyDictionary<long, ChainAccess>> GetChainAccessAsync(
        IReadOnlyCollection<long> entryIds, long? viewerId, IDbConnection? conn = null, IDbTransaction? tx = null,
        bool viewerIsAdmin = false)
    {
        var ids = entryIds.Distinct().ToArray();
        if (ids.Length == 0) return new Dictionary<long, ChainAccess>();

        const string sql = """
            WITH RECURSIVE chain AS (
                SELECT e.id AS start_id, e.parent_id, e.visibility, e.author_id, e.kind, e.deleted_at,
                       coalesce(r.author_id, e.author_id) AS root_author
                FROM entries e LEFT JOIN entries r ON r.id = e.root_id
                WHERE e.id = ANY(@ids)
                UNION ALL
                SELECT c.start_id, x.parent_id, x.visibility, x.author_id, x.kind, x.deleted_at, c.root_author
                FROM chain c JOIN entries x ON x.id = c.parent_id
            )
            SELECT start_id AS id,
                   bool_or(visibility = 'private' AND author_id IS DISTINCT FROM @viewerId::bigint
                           AND (parent_id IS NULL OR root_author IS DISTINCT FROM @viewerId::bigint)
                           AND NOT (@viewerIsAdmin AND kind = 'guestbook'))
                   -- A deleted post takes its whole thread with it, for everyone.
                   OR bool_or(parent_id IS NULL AND deleted_at IS NOT NULL) AS private_blocked,
                   bool_or(visibility = 'unlisted' AND author_id IS DISTINCT FROM @viewerId::bigint) AS unlisted,
                   bool_or(parent_id IS NULL AND visibility = 'protected') AS in_protected_thread
            FROM chain
            GROUP BY start_id
            """;
        IEnumerable<(long Id, bool PrivateBlocked, bool Unlisted, bool InProtectedThread)> rows;
        if (conn is null)
        {
            await using var own = await db.OpenConnectionAsync();
            rows = await own.QueryAsync<(long, bool, bool, bool)>(sql, new { ids, viewerId, viewerIsAdmin });
        }
        else
        {
            rows = await conn.QueryAsync<(long, bool, bool, bool)>(sql, new { ids, viewerId, viewerIsAdmin }, tx);
        }
        return rows.ToDictionary(r => r.Id, r => new ChainAccess(r.PrivateBlocked, r.Unlisted, r.InProtectedThread));
    }

    public async Task<EntryParts> GetPartsAsync(IReadOnlyCollection<long> entryIds, bool includeReferences = true)
    {
        var ids = entryIds.Distinct().ToArray();
        if (ids.Length == 0)
            return new EntryParts(Empty<EntryTagRow>(), Empty<EntryFileRow>(), Empty<EntryReferenceRow>());

        await using var conn = await db.OpenConnectionAsync();
        var tags = await conn.QueryAsync<EntryTagRow>("""
            SELECT et.entry_id, t.name
            FROM entry_tags et JOIN tags t ON t.id = et.tag_id
            WHERE et.entry_id = ANY(@ids)
            ORDER BY et.entry_id, et.position
            """, new { ids });
        var files = await conn.QueryAsync<EntryFileRow>("""
            SELECT ef.entry_id, f.id, f.file_name, f.content_type, f.size_bytes, f.encrypted
            FROM entry_files ef JOIN files f ON f.id = ef.file_id
            WHERE ef.entry_id = ANY(@ids)
            ORDER BY ef.entry_id, ef.position
            """, new { ids });
        var refs = includeReferences
            ? await conn.QueryAsync<EntryReferenceRow>("""
                SELECT ref.entry_id, ref.position, ref.kind, ref.url, ref.label, ref.authors, ref.title, ref.published,
                       ref.publisher, ref.volume, ref.issue, ref.page_start, ref.page_end, ref.doi,
                       t.id AS target_id, t.public_id AS target_public_id, tr.public_id AS target_root_public_id,
                       t.title AS target_title, tr.title AS target_root_title,
                       coalesce(t.deleted_at IS NOT NULL, false) AS target_deleted
                FROM entry_references ref
                LEFT JOIN entries t  ON t.id = ref.target_entry_id
                LEFT JOIN entries tr ON tr.id = t.root_id
                WHERE ref.entry_id = ANY(@ids)
                ORDER BY ref.entry_id, ref.position
                """, new { ids })
            : [];

        return new EntryParts(
            tags.ToLookup(x => x.EntryId), files.ToLookup(x => x.EntryId), refs.ToLookup(x => x.EntryId));
    }

    /// <summary>The post of the thread the entry <paramref name="publicId"/> is in (the entry itself for a post).</summary>
    public async Task<PostAccess?> GetPostAccessAsync(string publicId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<PostAccess>("""
            SELECT r.id AS "PostId", r.visibility = 'protected' AS "Protected", r.author_id AS "AuthorId", r.access_hash AS "AccessHash"
            FROM entries e JOIN entries r ON r.id = coalesce(e.root_id, e.id)
            WHERE e.public_id = @publicId
            """, new { publicId });
    }

    /// <summary>Sets the access proof of the author's live protected post. False when there is no such post.</summary>
    public async Task<bool> SetAccessHashAsync(long postId, long authorId, byte[] accessHash)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteAsync("""
            UPDATE entries SET access_hash = @accessHash
            WHERE id = @postId AND author_id = @authorId AND parent_id IS NULL AND visibility = 'protected' AND deleted_at IS NULL
            """, new { postId, authorId, accessHash }) == 1;
    }

    /// <summary>Live entries that reference <paramref name="id"/>. The caller filters them by access.</summary>
    public async Task<IReadOnlyList<BacklinkRow>> GetBacklinksAsync(long id)
    {
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<BacklinkRow>("""
            SELECT DISTINCT e.id, e.public_id, rt.public_id AS root_public_id, e.title, rt.title AS root_title, e.created_at
            FROM entry_references ref
            JOIN entries e ON e.id = ref.entry_id
            LEFT JOIN entries rt ON rt.id = e.root_id
            WHERE ref.target_entry_id = @id AND e.deleted_at IS NULL
            ORDER BY e.created_at DESC
            """, new { id });
        return rows.AsList();
    }

    /// <summary>
    /// Entries (posts and replies alike) matching every term in title, body, tags or category name,
    /// newest first, at most <paramref name="limit"/>. Only public and protected posts and the
    /// replies of public posts qualify here (a protected post's replies are never listed); the caller still drops those under an unlisted or private ancestor.
    /// The snippet is a window of the body around the first term.
    /// </summary>
    public async Task<IReadOnlyList<EntryRow>> SearchAsync(IReadOnlyList<string> terms, int limit)
    {
        var args = new DynamicParameters(new { limit, first = terms[0] });
        var conditions = new List<string>();
        for (var i = 0; i < terms.Count; i++)
        {
            args.Add($"p{i}", "%" + EscapeLike(terms[i]) + "%");
            conditions.Add($"""
                ((coalesce(e.title, '') || ' ' || coalesce(e.body_text, e.body)) ILIKE @p{i}
                 OR c.name ILIKE @p{i}
                 OR EXISTS (SELECT 1 FROM entry_tags et JOIN tags t ON t.id = et.tag_id
                            WHERE et.entry_id = e.id AND t.name ILIKE @p{i}))
                """);
        }

        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<EntryRow>($"""
            SELECT e.id, e.public_id, e.parent_id, e.root_id, r.public_id AS root_public_id, r.title AS root_title,
                   e.depth, e.author_id, u.username AS author_username, u.display_name AS author_display_name, u.avatar_file_id AS author_avatar_file_id,
                   u.kind AS author_kind, u.provider AS author_provider, u.external_avatar_url AS author_external_avatar_url,
                   host(e.client_ip) AS client_ip, e.visibility,
                   coalesce(c.slug, rc.slug) AS category_slug, coalesce(c.name, rc.name) AS category_name, e.title,
                   substring(coalesce(e.body_text, e.body)
                             FROM greatest(strpos(lower(coalesce(e.body_text, e.body)), lower(@first)) - 80, 1) FOR 260) AS body,
                   e.created_at, e.updated_at, e.format, th.version AS thumb_version, th.width AS thumb_width, th.height AS thumb_height, th.alt AS thumb_alt, th.video AS thumb_video, th.shape AS thumb_shape, th.images AS thumb_images
            FROM entries e
            JOIN users u ON u.id = e.author_id
            LEFT JOIN entries r ON r.id = e.root_id
            LEFT JOIN categories c ON c.id = e.category_id
            LEFT JOIN categories rc ON rc.id = r.category_id
            LEFT JOIN entry_thumbnails th ON th.entry_id = e.id
            WHERE e.deleted_at IS NULL AND e.kind = 'post'
              AND e.visibility IN ('public', 'protected')
              AND (e.root_id IS NULL OR (r.deleted_at IS NULL AND r.visibility = 'public'))
              AND {string.Join(" AND ", conditions)}
            ORDER BY e.created_at DESC, e.id DESC
            LIMIT @limit
            """, args);
        return rows.AsList();
    }

    private static string EscapeLike(string s) => s.Replace(@"\", @"\\").Replace("%", @"\%").Replace("_", @"\_");

    public async Task<IReadOnlyList<(string Name, long Count)>> ListTagsAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<(string, long)>("""
            SELECT t.name, count(*) AS count
            FROM tags t
            JOIN entry_tags et ON et.tag_id = t.id
            JOIN entries e ON e.id = et.entry_id
            WHERE e.parent_id IS NULL AND e.deleted_at IS NULL AND e.kind = 'post' AND e.visibility IN ('public', 'protected')
            GROUP BY t.name
            ORDER BY count DESC, t.name
            """);
        return rows.AsList();
    }

    // ---- writes -----------------------------------------------------------------------------

    public async Task<(EntryWriteStatus Status, string? PublicId)> CreateAsync(
        long authorId, string? parentPublicId, EntryDraft draft, RequestMeta? meta = null)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();

        long? parentId = null;
        if (parentPublicId is not null)
        {
            // FOR SHARE keeps the parent from being deleted or changed until we commit.
            parentId = await conn.ExecuteScalarAsync<long?>(
                "SELECT id FROM entries WHERE public_id = @parentPublicId AND deleted_at IS NULL FOR SHARE",
                new { parentPublicId }, tx);
            if (parentId is null) return (EntryWriteStatus.ParentNotFound, null);

            // Hold the post until commit: if its protection changes meanwhile (UpdateAsync locks it
            // FOR UPDATE), this reply must be among the ones re-encoded, or be written after.
            var thread = await LockThreadAsync(conn, tx, parentId.Value, forUpdate: false);
            if (thread.Kind != draft.Kind) return (EntryWriteStatus.KindMismatch, null);
            var access = (await GetChainAccessAsync([parentId.Value], authorId, conn, tx)).GetValueOrDefault(parentId.Value, ChainAccess.Missing);
            if (access.PrivateBlocked) return (EntryWriteStatus.ParentNotFound, null);
            if (thread.Check(draft) is var fit and not EntryWriteStatus.Ok) return (fit, null);
        }

        var (check, refTargets) = await CheckLinksAsync(conn, tx, authorId, draft, selfId: null);
        if (check != EntryWriteStatus.Ok) return (check, null);
        var (categoryOk, categoryId) = await ResolveCategoryAsync(conn, tx, draft.Category);
        if (!categoryOk) return (EntryWriteStatus.InvalidCategory, null);

        var publicId = PublicId.New();
        var p = draft.Protection;
        var args = new
        {
            publicId, authorId, parentId, visibility = draft.Visibility.ToDb(), categoryId, draft.Title, draft.Body,
            draft.Format, draft.BodyText,
            kdfIterations = p?.Iterations, kdfSalt = p?.Salt, cipherIv = p?.Iv, ciphertext = p?.Ciphertext,
            clientIp = meta?.Ip, lang = parentId is null ? draft.Lang : null,
            translateTo = parentId is null ? draft.Targets.ToArray() : [], draft.Kind,
            publishAt = parentId is null ? draft.PublishAt : null,
        };
        // Root and depth come from the parent inside the INSERT, so they cannot disagree with the tree.
        var id = await conn.ExecuteScalarAsync<long>("""
            INSERT INTO entries (public_id, author_id, parent_id, root_id, depth, visibility, category_id, title, body,
                                 format, body_text,
                                 kdf_iterations, kdf_salt, cipher_iv, ciphertext, client_ip, lang, translate_to, kind, publish_at)
            SELECT @publicId, @authorId, par.id, coalesce(par.root_id, par.id), coalesce(par.depth + 1, 0),
                   @visibility, @categoryId, @Title, @Body, @Format, @BodyText, @kdfIterations, @kdfSalt, @cipherIv, @ciphertext,
                   @clientIp::inet, @lang, @translateTo::text[], coalesce(par.kind, @Kind), @publishAt::timestamptz
            FROM (SELECT 1) AS one
            LEFT JOIN entries par ON par.id = @parentId::bigint
            RETURNING id
            """, args, tx);

        await WritePartsAsync(conn, tx, id, draft, refTargets);
        if (parentId is null && p?.AccessHash is { } accessHash)
            await conn.ExecuteAsync("UPDATE entries SET access_hash = @accessHash WHERE id = @id", new { id, accessHash }, tx);
        await InsertRevisionAsync(conn, tx, id, 1, authorId, isSnapshot: true,
            RevisionCodec.Snapshot(RevisionContent.From(draft)), createdAt: null, meta);
        if (parentId is null && draft.Targets.Count > 0)
            await Translation.TranslationRepository.SyncAsync(conn, tx, id, draft.Targets, revision: 1, langChanged: false);
        await tx.CommitAsync();
        if (parentId is null && draft.Targets.Count > 0) translations.Enqueue(id);
        return (EntryWriteStatus.Ok, publicId);
    }

    /// <summary>
    /// Replaces a live entry's content and parts. Only the author may edit.
    /// A reply must fit its thread: encrypted with the post's key exactly when the post is protected.
    /// When a post's protection changes (protected or not, or a new password), every live reply
    /// changes with it: <paramref name="replies"/> must hold each one re-encoded by the post's author,
    /// at the revision the author read. Everything is stored in one transaction.
    /// </summary>
    public async Task<EntryWriteStatus> UpdateAsync(
        long id, long authorId, EntryDraft draft, RequestMeta? meta = null, IReadOnlyList<ReplyRewrite>? replies = null,
        bool republish = false)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();

        // Lock order is post, then replies, everywhere: a reply waits while its post re-keys.
        var thread = await LockThreadAsync(conn, tx, id, forUpdate: true);
        if (thread.RootId is null) return EntryWriteStatus.NotFound;
        if (thread.Kind != draft.Kind) return EntryWriteStatus.KindMismatch;
        var isRoot = thread.RootId == id;

        var access = (await GetChainAccessAsync([id], authorId, conn, tx)).GetValueOrDefault(id, ChainAccess.Missing);
        if (access.PrivateBlocked) return EntryWriteStatus.NotFound;

        var rewrites = replies ?? [];
        List<(long Id, ReplyRewrite Rewrite)> plan = [];
        if (!isRoot)
        {
            if (rewrites.Count > 0) return EntryWriteStatus.InvalidReplyRewrite;
            if (thread.Check(draft) is var fit and not EntryWriteStatus.Ok) return fit;
        }
        else
        {
            var next = ThreadKey.Of(draft);
            if (!thread.SameKey(next))
            {
                var live = (await conn.QueryAsync<(long Id, string PublicId, int Revision, string Visibility)>("""
                    SELECT id, public_id, revision, visibility FROM entries
                    WHERE root_id = @id AND deleted_at IS NULL
                    ORDER BY id
                    FOR UPDATE
                    """, new { id }, tx)).ToList();
                var byId = rewrites.GroupBy(r => r.PublicId).ToDictionary(g => g.Key, g => g.First());
                if (byId.Count != rewrites.Count) return EntryWriteStatus.InvalidReplyRewrite;
                foreach (var reply in live)
                {
                    if (!byId.Remove(reply.PublicId, out var rw)) return EntryWriteStatus.RepliesMustFollow;
                    if (rw.Revision != reply.Revision) return EntryWriteStatus.ReplyConflict;
                    if (rw.Draft.Visibility.ToDb() != reply.Visibility) return EntryWriteStatus.InvalidReplyRewrite;
                    if (rw.Draft.Kind != thread.Kind) return EntryWriteStatus.KindMismatch;
                    if (next.Check(rw.Draft) != EntryWriteStatus.Ok) return EntryWriteStatus.InvalidReplyRewrite;
                    plan.Add((reply.Id, rw));
                }
                // Left over: replies deleted since the author read the thread are fine to skip;
                // anything else is not a reply of this post.
                if (byId.Count > 0)
                {
                    var leftover = byId.Keys.ToArray();
                    var deleted = await conn.ExecuteScalarAsync<int>(
                        "SELECT count(*)::int FROM entries WHERE public_id = ANY(@leftover) AND root_id = @id AND deleted_at IS NOT NULL",
                        new { leftover, id }, tx);
                    if (deleted != leftover.Length) return EntryWriteStatus.InvalidReplyRewrite;
                }
            }
            else if (rewrites.Count > 0)
            {
                return EntryWriteStatus.InvalidReplyRewrite;
            }
        }

        var (previousLang, previousVisibility) = isRoot
            ? await conn.QuerySingleAsync<(string?, string)>("SELECT lang, visibility FROM entries WHERE id = @id", new { id }, tx)
            : (null, "");
        // The schedule goes before the visibility can change (only a private post has one), and comes back after.
        if (isRoot) await conn.ExecuteAsync("UPDATE entries SET publish_at = NULL WHERE id = @id AND publish_at IS NOT NULL", new { id }, tx);
        var status = await ApplyAsync(conn, tx, id, authorId, draft, meta, editorIsAuthor: true);
        if (status != EntryWriteStatus.Ok) return status;
        foreach (var (replyId, rw) in plan)
        {
            status = await ApplyAsync(conn, tx, replyId, authorId, rw.Draft, meta, editorIsAuthor: false);
            if (status != EntryWriteStatus.Ok) return status;
        }
        if (isRoot)
        {
            // A private post made visible may be dated now, as if it had just been published.
            var redate = republish && previousVisibility == "private" && draft.Visibility != Visibility.Private;
            if (draft.PublishAt is not null || redate)
                await conn.ExecuteAsync("""
                    UPDATE entries SET publish_at = @publishAt, created_at = CASE WHEN @redate THEN now() ELSE created_at END
                    WHERE id = @id
                    """, new { id, publishAt = draft.PublishAt, redate }, tx);
            // Language settings are not content: they change without a new revision.
            var revision = await conn.ExecuteScalarAsync<int>(
                "UPDATE entries SET lang = @Lang, translate_to = @targets::text[] WHERE id = @id RETURNING revision",
                new { id, draft.Lang, targets = draft.Targets.ToArray() }, tx);
            await Translation.TranslationRepository.SyncAsync(conn, tx, id, draft.Targets, revision, previousLang != draft.Lang);
            // The access proof follows the key: a new one when sent, none once the key changes without one
            // (protection off, or a restored revision under another password), else the current one stays.
            var accessHash = draft.Protection?.AccessHash;
            if (accessHash is not null || !thread.SameKey(ThreadKey.Of(draft)))
                await conn.ExecuteAsync("UPDATE entries SET access_hash = @accessHash WHERE id = @id", new { id, accessHash }, tx);
        }
        await tx.CommitAsync();
        if (isRoot && draft.Targets.Count > 0) translations.Enqueue(id);
        return EntryWriteStatus.Ok;
    }

    /// <summary>
    /// Writes one entry's new version and its revision. The caller holds the transaction and has
    /// checked the thread rules. <paramref name="editorIsAuthor"/> is false only for replies a
    /// post's author re-encodes; those keep their own author and may keep their own files.
    /// </summary>
    private async Task<EntryWriteStatus> ApplyAsync(
        NpgsqlConnection conn, IDbTransaction tx, long id, long editorId, EntryDraft draft, RequestMeta? meta, bool editorIsAuthor)
    {
        var (categoryOk, categoryId) = await ResolveCategoryAsync(conn, tx, draft.Category);
        if (!categoryOk) return EntryWriteStatus.InvalidCategory;

        // Lock the row and read the version being replaced: the delta is computed against it.
        var current = await LoadContentAsync(conn, tx, id, forUpdate: true);
        if (current is null) return EntryWriteStatus.NotFound;
        var next = RevisionContent.From(draft);
        var delta = RevisionCodec.Delta(current.Content, next);
        if (RevisionCodec.IsEmpty(delta)) return EntryWriteStatus.Ok;   // nothing changed: no new revision

        var p = draft.Protection;
        var n = await conn.ExecuteAsync("""
            UPDATE entries
            SET visibility = @visibility, category_id = @categoryId, title = @Title, body = @Body, revision = revision + 1,
                format = @Format, body_text = @BodyText,
                kdf_iterations = @kdfIterations, kdf_salt = @kdfSalt, cipher_iv = @cipherIv, ciphertext = @ciphertext,
                updated_at = now()
            WHERE id = @id AND (NOT @editorIsAuthor OR author_id = @editorId) AND deleted_at IS NULL
            """, new
            {
                id, editorId, editorIsAuthor, visibility = draft.Visibility.ToDb(), categoryId, draft.Title, draft.Body,
                draft.Format, draft.BodyText,
                kdfIterations = p?.Iterations, kdfSalt = p?.Salt, cipherIv = p?.Iv, ciphertext = p?.Ciphertext,
            }, tx);
        if (n != 1) return EntryWriteStatus.NotFound;

        var (check, refTargets) = await CheckLinksAsync(conn, tx, editorId, draft, selfId: id);
        if (check != EntryWriteStatus.Ok) return check;

        await DeletePartsAsync(conn, tx, id);
        await WritePartsAsync(conn, tx, id, draft, refTargets);

        // Entries created before revisions existed get their current version recorded first.
        var hasHistory = await conn.ExecuteScalarAsync<bool>(
            "SELECT EXISTS (SELECT 1 FROM entry_revisions WHERE entry_id = @id)", new { id }, tx);
        if (!hasHistory)
        {
            var authorId = await conn.ExecuteScalarAsync<long>("SELECT author_id FROM entries WHERE id = @id", new { id }, tx);
            await InsertRevisionAsync(conn, tx, id, current.Revision, authorId, isSnapshot: true,
                RevisionCodec.Snapshot(current.Content), current.UpdatedAt, meta: null);
        }

        var revision = current.Revision + 1;
        var snapshot = RevisionCodec.NeedsSnapshot(revision, current.Content, next);
        await InsertRevisionAsync(conn, tx, id, revision, editorId, snapshot,
            snapshot ? RevisionCodec.Snapshot(next) : delta, createdAt: null, meta);
        return EntryWriteStatus.Ok;
    }

    /// <summary>
    /// Makes public the scheduled posts whose time has come (<paramref name="nowUtc"/>, the database's
    /// clock when null): each as a new revision by its author, dated the time it was scheduled for.
    /// Returns the posts it published.
    /// </summary>
    public async Task<IReadOnlyList<long>> PublishDueAsync(DateTime? nowUtc = null, CancellationToken ct = default)
    {
        await using var conn = await db.OpenConnectionAsync(ct);
        var due = (await conn.QueryAsync<long>("""
            SELECT id FROM entries
            WHERE publish_at <= coalesce(@nowUtc::timestamptz, now()) AND deleted_at IS NULL
            ORDER BY publish_at, id LIMIT 100
            """, new { nowUtc })).AsList();
        var done = new List<long>();
        foreach (var id in due)
        {
            await using var tx = await conn.BeginTransactionAsync(ct);
            var authorId = await conn.ExecuteScalarAsync<long?>("""
                SELECT author_id FROM entries
                WHERE id = @id AND publish_at <= coalesce(@nowUtc::timestamptz, now()) AND deleted_at IS NULL
                FOR UPDATE
                """, new { id, nowUtc }, tx);
            if (authorId is null) continue;   // edited or deleted meanwhile
            var current = await LoadContentAsync(conn, tx, id, forUpdate: true);
            if (current is null) continue;
            var next = current.Content with { Visibility = Visibility.Public.ToDb() };

            // SET reads the row as it was: the post is dated the time it was scheduled for.
            await conn.ExecuteAsync("""
                UPDATE entries
                SET visibility = 'public', created_at = publish_at, publish_at = NULL, revision = revision + 1, updated_at = now()
                WHERE id = @id
                """, new { id }, tx);
            var hasHistory = await conn.ExecuteScalarAsync<bool>(
                "SELECT EXISTS (SELECT 1 FROM entry_revisions WHERE entry_id = @id)", new { id }, tx);
            if (!hasHistory)
                await InsertRevisionAsync(conn, tx, id, current.Revision, authorId.Value, isSnapshot: true,
                    RevisionCodec.Snapshot(current.Content), current.UpdatedAt, meta: null);
            var revision = current.Revision + 1;
            var snapshot = RevisionCodec.NeedsSnapshot(revision, current.Content, next);
            await InsertRevisionAsync(conn, tx, id, revision, authorId.Value, snapshot,
                snapshot ? RevisionCodec.Snapshot(next) : RevisionCodec.Delta(current.Content, next), createdAt: null, meta: null);
            await tx.CommitAsync(ct);
            done.Add(id);
        }
        return done;
    }

    /// <summary>A thread's post and the key its replies must be encrypted with (none when it is not protected).</summary>
    private sealed record ThreadKey(bool Protected, int? Iterations, byte[]? Salt)
    {
        public long? RootId { get; init; }
        /// <summary>The thread's kind (<see cref="EntryKinds"/>): what its entries were checked as must match.</summary>
        public string Kind { get; init; } = EntryKinds.Post;

        public static ThreadKey Of(EntryDraft post) =>
            new(post.Visibility == Visibility.Protected, post.Protection?.Iterations, post.Protection?.Salt);

        /// <summary>Same password and parameters: replies encrypted under one stay readable under the other.</summary>
        public bool SameKey(ThreadKey other) =>
            Protected == other.Protected
            && (!Protected || (Iterations == other.Iterations && Salt!.AsSpan().SequenceEqual(other.Salt)));

        /// <summary>Replies use the post's salt and iterations, so one derived key opens the whole thread.</summary>
        public EntryWriteStatus Check(EntryDraft reply) => Protected
            ? reply.Protection is { } p && p.Iterations == Iterations && p.Salt.AsSpan().SequenceEqual(Salt)
                ? EntryWriteStatus.Ok : EntryWriteStatus.ProtectedThread
            : reply.Encrypted ? EntryWriteStatus.UnprotectedThread : EntryWriteStatus.Ok;
    }

    /// <summary>
    /// Locks the post of <paramref name="entryId"/>'s thread and reads its key: FOR UPDATE when
    /// <paramref name="entryId"/> is that post and <paramref name="forUpdate"/> is set, FOR SHARE otherwise.
    /// </summary>
    private static async Task<ThreadKey> LockThreadAsync(NpgsqlConnection conn, IDbTransaction tx, long entryId, bool forUpdate)
    {
        var rootId = await conn.ExecuteScalarAsync<long?>(
            "SELECT coalesce(root_id, id) FROM entries WHERE id = @entryId AND deleted_at IS NULL", new { entryId }, tx);
        if (rootId is null) return new ThreadKey(false, null, null);
        var row = await conn.QuerySingleAsync<(string Visibility, int? Iterations, byte[]? Salt, string Kind)>($"""
            SELECT visibility, kdf_iterations, kdf_salt, kind FROM entries WHERE id = @rootId
            {(forUpdate && rootId == entryId ? "FOR UPDATE" : "FOR SHARE")}
            """, new { rootId }, tx);
        return new ThreadKey(row.Visibility == "protected", row.Iterations, row.Salt) { RootId = rootId, Kind = row.Kind };
    }

    public sealed record LoadedContent(RevisionContent Content, int Revision, DateTime UpdatedAt);

    /// <summary>The current (cached) version of an entry, in revision form.</summary>
    public async Task<LoadedContent?> LoadContentAsync(long id)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await LoadContentAsync(conn, null, id, forUpdate: false);
    }

    private static async Task<LoadedContent?> LoadContentAsync(NpgsqlConnection conn, IDbTransaction? tx, long id, bool forUpdate)
    {
        var row = await conn.QuerySingleOrDefaultAsync<(string Visibility, string? Category, string? Title, string Body,
            int? KdfIterations, byte[]? KdfSalt, byte[]? CipherIv, byte[]? Ciphertext, int Revision, DateTime UpdatedAt, string Format)>($"""
            SELECT e.visibility, c.slug, e.title, e.body, e.kdf_iterations, e.kdf_salt, e.cipher_iv, e.ciphertext,
                   e.revision, e.updated_at, e.format
            FROM entries e LEFT JOIN categories c ON c.id = e.category_id
            WHERE e.id = @id AND e.deleted_at IS NULL
            {(forUpdate ? "FOR UPDATE OF e" : "")}
            """, new { id }, tx);
        if (row == default) return null;

        var tags = await conn.QueryAsync<string>("""
            SELECT t.name FROM entry_tags et JOIN tags t ON t.id = et.tag_id WHERE et.entry_id = @id ORDER BY et.position
            """, new { id }, tx);
        var files = await conn.QueryAsync<Guid>(
            "SELECT file_id FROM entry_files WHERE entry_id = @id ORDER BY position", new { id }, tx);
        var refs = await conn.QueryAsync<ReferenceDraft>("""
            SELECT r.kind AS "Kind", t.public_id AS "EntryId", r.label AS "Label", r.authors AS "Authors",
                   r.title AS "Title", r.published AS "Date", r.publisher AS "Publisher", r.volume AS "Volume",
                   r.issue AS "Issue", r.page_start AS "PageStart", r.page_end AS "PageEnd", r.doi AS "Doi", r.url AS "Url"
            FROM entry_references r LEFT JOIN entries t ON t.id = r.target_entry_id
            WHERE r.entry_id = @id ORDER BY r.position
            """, new { id }, tx);

        var protection = row.Ciphertext is null ? null : new ProtectionContent(row.KdfIterations!.Value,
            Convert.ToBase64String(row.KdfSalt!), Convert.ToBase64String(row.CipherIv!), Convert.ToBase64String(row.Ciphertext));
        var content = new RevisionContent(row.Visibility, row.Category, row.Title, row.Body,
            tags.AsList(), files.AsList(), refs.AsList(), protection, row.Format);
        return new LoadedContent(content, row.Revision, row.UpdatedAt);
    }

    private static Task InsertRevisionAsync(NpgsqlConnection conn, IDbTransaction tx, long entryId, int revision,
        long editorId, bool isSnapshot, System.Text.Json.Nodes.JsonObject data, DateTime? createdAt, RequestMeta? meta)
    {
        meta ??= RequestMeta.None;
        var args = new
        {
            entryId, revision, editorId, isSnapshot, data = data.ToJsonString(),
            at = createdAt is { } c ? DateTime.SpecifyKind(c, DateTimeKind.Utc) : DateTime.UtcNow,
            ip = meta.Ip, ua = meta.UserAgent, lang = meta.AcceptLanguage, referer = meta.Referer, hints = meta.ClientHintsJson,
        };
        return conn.ExecuteAsync($"""
            INSERT INTO entry_revisions (entry_id, revision, editor_id, is_snapshot, data, created_at,
                                         client_ip, user_agent, accept_language, referer, client_hints)
            VALUES (@entryId, @revision, @editorId, @isSnapshot, @data::jsonb, {(createdAt is null ? "now()" : "@at")},
                    @ip::inet, @ua, @lang, @referer, @hints::jsonb)
            """, args, tx);
    }

    /// <summary>
    /// Deletes an entry. A post: it and every reply under it are wiped in one transaction (database
    /// function <c>bytelog_wipe_thread</c>, migration 0031): content, ciphertext, parts, history,
    /// translations, thumbnails and the thread's drafts; rows stay as empty tombstones. Files nothing else
    /// uses go too, their bytes right after the commit (<see cref="Files.FilePurger"/>).
    /// A reply: only marked deleted, by its author or an admin (<paramref name="deletedBy"/>); everything
    /// it held stays for admins to read and restore (<see cref="RestoreAsync"/>), and nobody else sees it.
    /// </summary>
    public async Task<bool> DeleteAsync(long id, string deletedBy = "author", long? byUser = null)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var isReply = await conn.ExecuteScalarAsync<bool?>(
            "SELECT parent_id IS NOT NULL FROM entries WHERE id = @id AND deleted_at IS NULL FOR UPDATE", new { id }, tx);
        if (isReply is null) return false;
        if (isReply.Value)
        {
            await conn.ExecuteAsync("""
                UPDATE entries SET deleted_at = now(), deleted_by = @deletedBy, deleted_by_user = @byUser
                WHERE id = @id AND deleted_at IS NULL
                """, new { id, deletedBy, byUser }, tx);
            await tx.CommitAsync();
            return true;
        }

        await conn.ExecuteAsync("SELECT bytelog_wipe_thread(@id)", new { id }, tx);
        await tx.CommitAsync();
        try { await purger.PurgeAsync(); }
        catch (Exception e) when (e is NpgsqlException or IOException) { /* the purge service tries again */ }
        return true;
    }

    /// <summary>
    /// Brings back a reply deleted with its content kept, as it was (author, content, files, history),
    /// and records who brought it back. Not when its post is gone, or when the post's protection changed
    /// since (the reply would be ciphertext under a key the thread no longer has, or plain in a protected thread).
    /// </summary>
    public async Task<EntryWriteStatus> RestoreAsync(long id, long adminId)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var row = await conn.QuerySingleOrDefaultAsync<(long? RootId, string? DeletedBy, int? Iterations, byte[]? Salt, bool Encrypted)>("""
            SELECT root_id, deleted_by, kdf_iterations, kdf_salt, ciphertext IS NOT NULL FROM entries
            WHERE id = @id AND parent_id IS NOT NULL AND deleted_at IS NOT NULL
            FOR UPDATE
            """, new { id }, tx);
        if (row == default || row.DeletedBy is null || row.RootId is null) return EntryWriteStatus.NotRestorable;
        var root = await conn.QuerySingleOrDefaultAsync<(string Visibility, int? Iterations, byte[]? Salt, bool Gone)>("""
            SELECT visibility, kdf_iterations, kdf_salt, deleted_at IS NOT NULL FROM entries WHERE id = @rootId FOR SHARE
            """, new { rootId = row.RootId }, tx);
        if (root == default || root.Gone) return EntryWriteStatus.NotRestorable;
        if (!RestoreFits(root.Visibility == "protected", root.Iterations, root.Salt, row.Encrypted, row.Iterations, row.Salt))
            return EntryWriteStatus.RestoreStale;
        await conn.ExecuteAsync("""
            UPDATE entries SET deleted_at = NULL, deleted_by = NULL, deleted_by_user = NULL, restored_at = now(), restored_by = @adminId
            WHERE id = @id
            """, new { id, adminId }, tx);
        await tx.CommitAsync();
        return EntryWriteStatus.Ok;
    }

    /// <summary>
    /// Whether a deleted reply still fits its thread: encrypted under the post's current key (same salt and
    /// iterations) when the post is protected, plain when it is not.
    /// </summary>
    internal static bool RestoreFits(bool threadProtected, int? threadIterations, byte[]? threadSalt, bool encrypted, int? iterations, byte[]? salt) =>
        threadProtected
            ? encrypted && iterations == threadIterations && salt is not null && threadSalt is not null && salt.AsSpan().SequenceEqual(threadSalt)
            : !encrypted;

    /// <summary>Who a deletion is by: the reply's author withdrawing it, or an admin taking it down.</summary>
    public static string DeletedByOf(long authorId, long? deleterId) => authorId == deleterId ? "author" : "admin";

    /// <summary>Who deleted a reply and when, as admins see it (null when the entry is not a deleted reply).</summary>
    public async Task<DeletionInfo?> GetDeletionAsync(long id)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<DeletionInfo>("""
            SELECT e.deleted_at AS "DeletedAt", e.deleted_by AS "DeletedBy", u.username AS "ByUsername",
                   coalesce(u.display_name, u.username) AS "ByName", a.email AS "AuthorEmail"
            FROM entries e
            JOIN users a ON a.id = e.author_id
            LEFT JOIN users u ON u.id = e.deleted_by_user
            WHERE e.id = @id AND e.parent_id IS NOT NULL AND e.deleted_at IS NOT NULL
            """, new { id });
    }

    /// <summary>
    /// Files must be the author's own uploads, encrypted exactly when the entry is protected.
    /// Referenced entries must exist, be live, be visible to the author and not be the entry itself.
    /// Returns internal ids for the referenced entries, by public id.
    /// </summary>
    private async Task<(EntryWriteStatus, Dictionary<string, long>)> CheckLinksAsync(
        NpgsqlConnection conn, IDbTransaction tx, long authorId, EntryDraft draft, long? selfId)
    {
        var targets = new Dictionary<string, long>();

        if (draft.FileIds.Count > 0)
        {
            var ids = draft.FileIds.ToArray();
            var encrypted = draft.Encrypted;
            // Your own uploads, or files the entry already has (a post's author re-encoding a reply).
            var ok = await conn.ExecuteScalarAsync<int>("""
                SELECT count(*)::int FROM files f
                WHERE f.id = ANY(@ids) AND f.encrypted = @encrypted
                  AND (f.uploader_id = @authorId
                       OR EXISTS (SELECT 1 FROM entry_files ef WHERE ef.file_id = f.id AND ef.entry_id = @selfId::bigint))
                """, new { ids, authorId, encrypted, selfId }, tx);
            if (ok != ids.Length) return (EntryWriteStatus.InvalidFiles, targets);
        }

        var publicIds = draft.References.Where(r => r.EntryId is not null).Select(r => r.EntryId!).ToArray();
        if (publicIds.Length > 0)
        {
            var rows = await conn.QueryAsync<(long Id, string PublicId)>(
                "SELECT id, public_id FROM entries WHERE public_id = ANY(@publicIds) AND deleted_at IS NULL AND kind = 'post'",
                new { publicIds }, tx);
            foreach (var (tid, pid) in rows) targets[pid] = tid;
            if (targets.Count != publicIds.Length) return (EntryWriteStatus.InvalidReferences, targets);
            if (selfId is { } self && targets.ContainsValue(self)) return (EntryWriteStatus.InvalidReferences, targets);

            var access = await GetChainAccessAsync(targets.Values, authorId, conn, tx);
            if (targets.Values.Any(t => access.GetValueOrDefault(t, ChainAccess.Missing).PrivateBlocked))
                return (EntryWriteStatus.InvalidReferences, targets);
        }
        return (EntryWriteStatus.Ok, targets);
    }

    /// <summary>Category slug → id. (true, null) for no category; (false, _) for an unknown slug.</summary>
    private static async Task<(bool Ok, long? Id)> ResolveCategoryAsync(NpgsqlConnection conn, IDbTransaction tx, string? slug)
    {
        if (slug is null) return (true, null);
        var id = await conn.ExecuteScalarAsync<long?>(
            "SELECT id FROM categories WHERE slug = @slug FOR SHARE", new { slug }, tx);
        return (id is not null, id);
    }

    private static Task DeletePartsAsync(NpgsqlConnection conn, IDbTransaction tx, long id) =>
        conn.ExecuteAsync("""
            DELETE FROM entry_tags WHERE entry_id = @id;
            DELETE FROM entry_files WHERE entry_id = @id;
            DELETE FROM entry_references WHERE entry_id = @id;
            """, new { id }, tx);

    private static async Task WritePartsAsync(
        NpgsqlConnection conn, IDbTransaction tx, long entryId, EntryDraft draft, Dictionary<string, long> refTargets)
    {
        if (draft.Tags.Count > 0)
        {
            var names = draft.Tags.ToArray();
            await conn.ExecuteAsync("""
                INSERT INTO tags (name) SELECT unnest(@names) ON CONFLICT (name) DO NOTHING;
                INSERT INTO entry_tags (entry_id, tag_id, position)
                SELECT @entryId, t.id, a.ord::int
                FROM unnest(@names) WITH ORDINALITY AS a(name, ord)
                JOIN tags t ON t.name = a.name;
                """, new { entryId, names }, tx);
        }

        if (draft.FileIds.Count > 0)
        {
            var ids = draft.FileIds.ToArray();
            await conn.ExecuteAsync("""
                INSERT INTO entry_files (entry_id, file_id, position)
                SELECT @entryId, a.id, a.ord::int FROM unnest(@ids) WITH ORDINALITY AS a(id, ord)
                """, new { entryId, ids }, tx);
        }

        for (var i = 0; i < draft.References.Count; i++)
        {
            var r = draft.References[i];
            long? target = r.EntryId is null ? null : refTargets[r.EntryId];
            await conn.ExecuteAsync("""
                INSERT INTO entry_references (entry_id, position, kind, target_entry_id, label, authors, title, published,
                                              publisher, volume, issue, page_start, page_end, doi, url)
                VALUES (@entryId, @position, @Kind, @target, @Label, @Authors, @Title, @Date,
                        @Publisher, @Volume, @Issue, @PageStart, @PageEnd, @Doi, @Url)
                """, new
                {
                    entryId, position = i + 1, r.Kind, target, r.Label, r.Authors, r.Title, r.Date,
                    r.Publisher, r.Volume, r.Issue, r.PageStart, r.PageEnd, r.Doi, r.Url,
                }, tx);
        }
    }

    private static ILookup<long, T> Empty<T>() => Array.Empty<T>().ToLookup(_ => 0L);
}
