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

    /// <summary>Live entries the file is attached to (internal ids).</summary>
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
