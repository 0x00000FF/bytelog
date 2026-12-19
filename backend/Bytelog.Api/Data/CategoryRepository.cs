using Bytelog.Api.Entries;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Data;

public sealed class CategoryRow
{
    public long Id { get; init; }
    public string Slug { get; init; } = "";
    public string Name { get; init; } = "";
    public long? ParentId { get; init; }
    /// <summary>0-based order among siblings.</summary>
    public int Position { get; init; }
    /// <summary>Level in the tree; a root is 1.</summary>
    public int Depth { get; set; }
    /// <summary>Listed posts (public or protected) in this category itself.</summary>
    public long PostCount { get; init; }
    /// <summary>Listed posts in this category and all of its descendants.</summary>
    public long TotalPostCount { get; set; }

    public CategoryNode Node => new(Id, ParentId, Position, Name);
}

public enum CategoryWriteStatus { Ok, NotFound, SlugTaken, NameTaken, ParentNotFound, Cycle, TooDeep }

/// <summary>
/// Categories form a tree (see <see cref="CategoryTree"/> for the rules). Every change to the tree's
/// shape runs in one transaction that holds the table against other shape changes, so two admins
/// moving at once can't produce a cycle or gaps in the order.
/// </summary>
public sealed class CategoryRepository(NpgsqlDataSource db)
{
    /// <summary>Blocks other writers (and itself) but not readers, nor posts picking a category.</summary>
    private const string LockTree = "LOCK TABLE categories IN SHARE ROW EXCLUSIVE MODE";

    /// <summary>The whole tree in display order: each category right before its children.</summary>
    public async Task<IReadOnlyList<CategoryRow>> ListAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        return await ListAsync(conn, null);
    }

    private static async Task<IReadOnlyList<CategoryRow>> ListAsync(NpgsqlConnection conn, NpgsqlTransaction? tx)
    {
        var rows = (await conn.QueryAsync<CategoryRow>("""
            SELECT c.id, c.slug, c.name, c.parent_id, c.position,
                   (SELECT count(*) FROM entries e
                    WHERE e.category_id = c.id AND e.parent_id IS NULL AND e.deleted_at IS NULL
                      AND e.visibility IN ('public', 'protected')) AS post_count
            FROM categories c
            """, transaction: tx)).ToDictionary(r => r.Id);
        var ordered = CategoryTree.Flatten(rows.Values.Select(r => r.Node).ToList());
        var list = new List<CategoryRow>(ordered.Count);
        foreach (var (node, depth) in ordered)
        {
            var row = rows[node.Id];
            row.Depth = depth;
            row.TotalPostCount = row.PostCount;
            list.Add(row);
        }
        // Children come after their parent, so summing from the end adds each subtree up once.
        for (var i = list.Count - 1; i >= 0; i--)
            if (list[i].ParentId is { } p && rows.TryGetValue(p, out var parent)) parent.TotalPostCount += list[i].TotalPostCount;
        return list;
    }

    public async Task<CategoryRow?> GetAsync(string slug)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<CategoryRow>(
            "SELECT id, slug, name, parent_id, position FROM categories WHERE slug = @slug", new { slug });
    }

    /// <summary>Adds a category at the end of its parent's children (or of the roots).</summary>
    public async Task<(CategoryWriteStatus Status, CategoryRow? Row)> CreateAsync(string slug, string name, long? parentId)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await conn.ExecuteAsync(LockTree, transaction: tx);
        var nodes = await NodesAsync(conn, tx);
        var status = CategoryTree.CanAdd(nodes, parentId, out var position);
        if (status != CategoryTreeStatus.Ok) return (Of(status), null);
        try
        {
            var id = await conn.ExecuteScalarAsync<long>("""
                INSERT INTO categories (slug, name, parent_id, position) VALUES (@slug, @name, @parentId, @position)
                RETURNING id
                """, new { slug, name, parentId, position }, tx);
            await tx.CommitAsync();
            var depth = parentId is { } p ? CategoryTree.DepthOf(nodes, p) + 1 : 1;
            return (CategoryWriteStatus.Ok, new CategoryRow { Id = id, Slug = slug, Name = name, ParentId = parentId, Position = position, Depth = depth });
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            return (Conflict(ex), null);
        }
    }

    /// <summary>Renames a category (name and slug); its place in the tree stays.</summary>
    public async Task<CategoryWriteStatus> UpdateAsync(string slug, string newSlug, string name)
    {
        await using var conn = await db.OpenConnectionAsync();
        try
        {
            var n = await conn.ExecuteAsync(
                "UPDATE categories SET slug = @newSlug, name = @name WHERE slug = @slug",
                new { slug, newSlug, name });
            return n == 1 ? CategoryWriteStatus.Ok : CategoryWriteStatus.NotFound;
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            return Conflict(ex);
        }
    }

    /// <summary>Moves a category and its subtree; returns the whole tree afterwards.</summary>
    public async Task<(CategoryWriteStatus Status, IReadOnlyList<CategoryRow> Tree)> MoveAsync(long id, long? parentId, int index)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await conn.ExecuteAsync(LockTree, transaction: tx);
        var (status, changed) = CategoryTree.Move(await NodesAsync(conn, tx), id, parentId, index);
        if (status != CategoryTreeStatus.Ok) return (Of(status), []);
        await ApplyAsync(conn, tx, changed);
        var tree = await ListAsync(conn, tx);
        await tx.CommitAsync();
        return (CategoryWriteStatus.Ok, tree);
    }

    /// <summary>
    /// Deletes a category. Its children move up to its parent, in its place; its posts become
    /// uncategorized (ON DELETE SET NULL).
    /// </summary>
    public async Task<bool> DeleteAsync(string slug)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await conn.ExecuteAsync(LockTree, transaction: tx);
        var id = await conn.ExecuteScalarAsync<long?>("SELECT id FROM categories WHERE slug = @slug", new { slug }, tx);
        if (id is null) return false;
        var (status, changed) = CategoryTree.Remove(await NodesAsync(conn, tx), id.Value);
        if (status != CategoryTreeStatus.Ok) return false;
        await ApplyAsync(conn, tx, changed);
        await conn.ExecuteAsync("DELETE FROM categories WHERE id = @id", new { id }, tx);
        await tx.CommitAsync();
        return true;
    }

    private static async Task<List<CategoryNode>> NodesAsync(NpgsqlConnection conn, NpgsqlTransaction tx) =>
        (await conn.QueryAsync<(long Id, long? ParentId, int Position, string Name)>(
            "SELECT id, parent_id, position, name FROM categories", transaction: tx))
        .Select(r => new CategoryNode(r.Id, r.ParentId, r.Position, r.Name)).ToList();

    private static async Task ApplyAsync(NpgsqlConnection conn, NpgsqlTransaction tx, IReadOnlyList<CategoryNode> changed)
    {
        if (changed.Count == 0) return;
        await conn.ExecuteAsync("""
            UPDATE categories c SET parent_id = u.parent_id, position = u.position
            FROM unnest(@ids, @parents, @positions) AS u(id, parent_id, position)
            WHERE c.id = u.id
            """, new
        {
            ids = changed.Select(n => n.Id).ToArray(),
            parents = changed.Select(n => n.ParentId).ToArray(),
            positions = changed.Select(n => n.Position).ToArray(),
        }, tx);
    }

    private static CategoryWriteStatus Of(CategoryTreeStatus s) => s switch
    {
        CategoryTreeStatus.Ok => CategoryWriteStatus.Ok,
        CategoryTreeStatus.NotFound => CategoryWriteStatus.NotFound,
        CategoryTreeStatus.ParentNotFound => CategoryWriteStatus.ParentNotFound,
        CategoryTreeStatus.Cycle => CategoryWriteStatus.Cycle,
        _ => CategoryWriteStatus.TooDeep,
    };

    private static CategoryWriteStatus Conflict(PostgresException ex) =>
        ex.ConstraintName == "categories_name_lower_key" ? CategoryWriteStatus.NameTaken : CategoryWriteStatus.SlugTaken;
}
