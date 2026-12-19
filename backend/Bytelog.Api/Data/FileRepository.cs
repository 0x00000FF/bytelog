using Dapper;
using Npgsql;

namespace Bytelog.Api.Data;

public sealed class FileRow
{
    public Guid Id { get; init; }
    public long UploaderId { get; init; }
    public string FileName { get; init; } = "";
    public string ContentType { get; init; } = "";
    public long SizeBytes { get; init; }
    public byte[] Sha256 { get; init; } = [];
    public bool Encrypted { get; init; }
    public DateTime CreatedAt { get; init; }
}

public sealed class FileRepository(NpgsqlDataSource db)
{
    public async Task InsertAsync(FileRow f)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO files (id, uploader_id, file_name, content_type, size_bytes, sha256, encrypted)
            VALUES (@Id, @UploaderId, @FileName, @ContentType, @SizeBytes, @Sha256, @Encrypted)
            """, f);
    }

    public async Task<FileRow?> GetAsync(Guid id)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<FileRow>("""
            SELECT id, uploader_id, file_name, content_type, size_bytes, sha256, encrypted, created_at FROM files WHERE id = @id
            """, new { id });
    }

    /// <summary>Files by id, with whether each is attached to <paramref name="entryId"/> already.</summary>
    public async Task<IReadOnlyList<(Guid Id, long UploaderId, long SizeBytes, byte[] Sha256, bool Encrypted, bool Attached, string ContentType)>> GetManyAsync(
        IReadOnlyCollection<Guid> ids, long? entryId)
    {
        var arr = ids.Distinct().ToArray();
        if (arr.Length == 0) return [];
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<(Guid, long, long, byte[], bool, bool, string)>("""
            SELECT f.id, f.uploader_id, f.size_bytes, f.sha256, f.encrypted,
                   EXISTS (SELECT 1 FROM entry_files ef WHERE ef.file_id = f.id AND ef.entry_id = @entryId::bigint) AS attached,
                   f.content_type
            FROM files f WHERE f.id = ANY(@arr)
            """, new { arr, entryId });
        return rows.AsList();
    }

    /// <summary>The ids among <paramref name="ids"/> that name stored link-preview images (thumbnails of pages and videos).</summary>
    public async Task<IReadOnlySet<Guid>> ExistingPreviewImagesAsync(IReadOnlyCollection<Guid> ids)
    {
        var arr = ids.Distinct().ToArray();
        if (arr.Length == 0) return new HashSet<Guid>();
        await using var conn = await db.OpenConnectionAsync();
        return (await conn.QueryAsync<Guid>("SELECT id FROM link_preview_images WHERE id = ANY(@arr)", new { arr })).ToHashSet();
    }

    /// <summary>The bytes of the user's uploads that no live entry shows and that are not a profile picture.</summary>
    public async Task<long> PendingBytesAsync(long uploaderId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<long>("""
            SELECT coalesce(sum(f.size_bytes), 0)::bigint FROM files f
            WHERE f.uploader_id = @uploaderId
              AND NOT EXISTS (SELECT 1 FROM entry_files ef JOIN entries e ON e.id = ef.entry_id
                              WHERE ef.file_id = f.id AND e.deleted_at IS NULL)
              AND NOT EXISTS (SELECT 1 FROM users u WHERE u.avatar_file_id = f.id)
            """, new { uploaderId });
    }

    /// <summary>Live entries the file is attached to (internal ids).</summary>
    /// <summary>The post (thread root) of each live entry the file is attached to, with what guards a protected one.</summary>
    /// <param name="includeDeletedReplies">
    /// Also replies deleted with their content kept (admins read and restore those). The caller still
    /// applies the thread's access rules: a deleted post takes its replies' files with it.
    /// </param>
    public async Task<IReadOnlyList<(long EntryId, PostAccess Post)>> GetAttachedPostsAsync(Guid id, bool includeDeletedReplies = false)
    {
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<(long EntryId, long PostId, bool Protected, long AuthorId, byte[]? AccessHash)>("""
            SELECT e.id, r.id, r.visibility = 'protected', r.author_id, r.access_hash
            FROM entry_files ef
            JOIN entries e ON e.id = ef.entry_id
            JOIN entries r ON r.id = coalesce(e.root_id, e.id)
            WHERE ef.file_id = @id
              AND (e.deleted_at IS NULL OR (@includeDeletedReplies AND e.parent_id IS NOT NULL AND e.deleted_by IS NOT NULL))
            """, new { id, includeDeletedReplies });
        return rows.Select(r => (r.EntryId, new PostAccess(r.PostId, r.Protected, r.AuthorId, r.AccessHash))).ToList();
    }

    public async Task<IReadOnlyList<long>> GetAttachedEntryIdsAsync(Guid id)
    {
        await using var conn = await db.OpenConnectionAsync();
        var ids = await conn.QueryAsync<long>("""
            SELECT e.id FROM entry_files ef JOIN entries e ON e.id = ef.entry_id
            WHERE ef.file_id = @id AND e.deleted_at IS NULL
            """, new { id });
        return ids.AsList();
    }
}
