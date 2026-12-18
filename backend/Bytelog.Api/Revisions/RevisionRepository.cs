using System.Text.Json.Nodes;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Revisions;

public sealed class RevisionRow
{
    public int Revision { get; init; }
    public DateTime CreatedAt { get; init; }
    public string Editor { get; init; } = "";
    public bool IsSnapshot { get; init; }
}

/// <summary>Reads history. Writes happen in EntryRepository, in the same transaction as the entry.</summary>
public sealed class RevisionRepository(NpgsqlDataSource db)
{
    public async Task<IReadOnlyList<RevisionRow>> ListAsync(long entryId)
    {
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<RevisionRow>("""
            SELECT r.revision, r.created_at, u.username AS editor, r.is_snapshot
            FROM entry_revisions r JOIN users u ON u.id = r.editor_id
            WHERE r.entry_id = @entryId
            ORDER BY r.revision DESC
            """, new { entryId });
        return rows.AsList();
    }

    /// <summary>
    /// Rebuilds one revision: the nearest snapshot at or before it, then the deltas up to it
    /// (at most <see cref="RevisionCodec.SnapshotEvery"/> - 1 of them). Null when it does not exist.
    /// </summary>
    public async Task<(RevisionRow Row, RevisionContent Content)?> GetAsync(long entryId, int revision)
    {
        await using var conn = await db.OpenConnectionAsync();
        var chain = (await conn.QueryAsync<(int Revision, DateTime CreatedAt, string Editor, bool IsSnapshot, string Data)>("""
            SELECT r.revision, r.created_at, u.username, r.is_snapshot, r.data::text
            FROM entry_revisions r JOIN users u ON u.id = r.editor_id
            WHERE r.entry_id = @entryId AND r.revision <= @revision
              AND r.revision >= (SELECT max(revision) FROM entry_revisions
                                 WHERE entry_id = @entryId AND revision <= @revision AND is_snapshot)
            ORDER BY r.revision
            """, new { entryId, revision })).AsList();
        if (chain.Count == 0 || chain[^1].Revision != revision || !chain[0].IsSnapshot) return null;

        var content = RevisionCodec.Read(JsonNode.Parse(chain[0].Data)!.AsObject());
        foreach (var step in chain.Skip(1))
            content = RevisionCodec.Apply(content, JsonNode.Parse(step.Data)!.AsObject());

        var last = chain[^1];
        return (new RevisionRow { Revision = last.Revision, CreatedAt = last.CreatedAt, Editor = last.Editor, IsSnapshot = last.IsSnapshot }, content);
    }
}
