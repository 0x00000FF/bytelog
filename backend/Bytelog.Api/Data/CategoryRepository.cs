using Dapper;
using Npgsql;

namespace Bytelog.Api.Data;

public sealed class CategoryRow
{
    public long Id { get; init; }
    public string Slug { get; init; } = "";
    public string Name { get; init; } = "";
    public int Position { get; init; }
    /// <summary>Listed posts (public or protected) in this category.</summary>
    public long PostCount { get; init; }
}

public enum CategoryWriteStatus { Ok, NotFound, SlugTaken, NameTaken }

public sealed class CategoryRepository(NpgsqlDataSource db)
{
    public async Task<IReadOnlyList<CategoryRow>> ListAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<CategoryRow>("""
            SELECT c.id, c.slug, c.name, c.position,
                   (SELECT count(*) FROM entries e
                    WHERE e.category_id = c.id AND e.parent_id IS NULL AND e.deleted_at IS NULL
                      AND e.visibility IN ('public', 'protected')) AS post_count
            FROM categories c
            ORDER BY c.position, c.name
            """);
        return rows.AsList();
    }

    public async Task<CategoryRow?> GetAsync(string slug)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<CategoryRow>(
            "SELECT id, slug, name, position FROM categories WHERE slug = @slug", new { slug });
    }

    public async Task<CategoryWriteStatus> CreateAsync(string slug, string name, int position)
    {
        await using var conn = await db.OpenConnectionAsync();
        try
        {
            await conn.ExecuteAsync(
                "INSERT INTO categories (slug, name, position) VALUES (@slug, @name, @position)",
                new { slug, name, position });
            return CategoryWriteStatus.Ok;
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            return Conflict(ex);
        }
    }

    public async Task<CategoryWriteStatus> UpdateAsync(string slug, string newSlug, string name, int position)
    {
        await using var conn = await db.OpenConnectionAsync();
        try
        {
            var n = await conn.ExecuteAsync(
                "UPDATE categories SET slug = @newSlug, name = @name, position = @position WHERE slug = @slug",
                new { slug, newSlug, name, position });
            return n == 1 ? CategoryWriteStatus.Ok : CategoryWriteStatus.NotFound;
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            return Conflict(ex);
        }
    }

    /// <summary>Posts in the category become uncategorized (ON DELETE SET NULL).</summary>
    public async Task<bool> DeleteAsync(string slug)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteAsync("DELETE FROM categories WHERE slug = @slug", new { slug }) == 1;
    }

    private static CategoryWriteStatus Conflict(PostgresException ex) =>
        ex.ConstraintName == "categories_name_lower_key" ? CategoryWriteStatus.NameTaken : CategoryWriteStatus.SlugTaken;
}
