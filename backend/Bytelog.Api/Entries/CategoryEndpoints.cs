using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Entries;

/// <param name="Slug">Optional; derived from the name when it can be.</param>
/// <param name="ParentId">Creating only: the parent, or none for a top-level category. Updates keep the place.</param>
public sealed record CategoryInput(string? Name, string? Slug, long? ParentId);

/// <param name="ParentId">The new parent, or null for top level.</param>
/// <param name="Index">0-based place among the new siblings (clamped).</param>
public sealed record CategoryMoveInput(long? ParentId, int Index);

/// <summary>Categories are public to read and managed by admins.</summary>
public static class CategoryEndpoints
{
    public static void MapCategoryEndpoints(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/categories").WithTags("Categories");
        g.MapGet("/", List);
        g.MapPost("/", Create).RequireAuthorization(p => p.RequireRole(CurrentUser.AdminRole));
        g.MapPut("/{slug}", Update).RequireAuthorization(p => p.RequireRole(CurrentUser.AdminRole));
        g.MapDelete("/{slug}", Delete).RequireAuthorization(p => p.RequireRole(CurrentUser.AdminRole));

        app.MapGroup("/api/admin/categories").WithTags("Categories")
            .RequireAuthorization(p => p.RequireRole(CurrentUser.AdminRole))
            .MapPost("/{id:long}/move", Move);
    }

    private static CategoryDto Dto(CategoryRow c) =>
        new(c.Id, c.Slug, c.Name, c.ParentId, c.Position, c.Depth, c.PostCount, c.TotalPostCount);

    private static async Task<Ok<List<CategoryDto>>> List(CategoryRepository repo) =>
        TypedResults.Ok((await repo.ListAsync()).Select(Dto).ToList());

    private static async Task<Results<Created<CategoryDto>, ValidationProblem>> Create(CategoryInput input, CategoryRepository repo)
    {
        if (!TryValidate(input, out var slug, out var name, out var errors)) return TypedResults.ValidationProblem(errors);
        var (status, row) = await repo.CreateAsync(slug, name, input.ParentId);
        if (status != CategoryWriteStatus.Ok || row is null) return Conflict(status);
        return TypedResults.Created($"/api/categories/{Uri.EscapeDataString(slug)}", Dto(row));
    }

    private static async Task<Results<NoContent, NotFound, ValidationProblem>> Update(
        string slug, CategoryInput input, CategoryRepository repo)
    {
        if (!EntryRules.TryNormalizeSlug(slug, out var current)) return TypedResults.NotFound();
        if (!TryValidate(input, out var newSlug, out var name, out var errors)) return TypedResults.ValidationProblem(errors);
        return await repo.UpdateAsync(current, newSlug, name) switch
        {
            CategoryWriteStatus.Ok => TypedResults.NoContent(),
            CategoryWriteStatus.NotFound => TypedResults.NotFound(),
            var s => Conflict(s),
        };
    }

    /// <summary>Children of a deleted category move up to its parent; its posts become uncategorized.</summary>
    private static async Task<Results<NoContent, NotFound>> Delete(string slug, CategoryRepository repo) =>
        EntryRules.TryNormalizeSlug(slug, out var s) && await repo.DeleteAsync(s) ? TypedResults.NoContent() : TypedResults.NotFound();

    private static async Task<Results<Ok<List<CategoryDto>>, NotFound, ValidationProblem>> Move(
        long id, CategoryMoveInput input, CategoryRepository repo)
    {
        var (status, tree) = await repo.MoveAsync(id, input.ParentId, input.Index);
        return status switch
        {
            CategoryWriteStatus.Ok => TypedResults.Ok(tree.Select(Dto).ToList()),
            CategoryWriteStatus.NotFound => TypedResults.NotFound(),
            var s => Conflict(s),
        };
    }

    private static bool TryValidate(CategoryInput input, out string slug, out string name, out Dictionary<string, string[]> errors)
    {
        errors = [];
        slug = "";
        if (!EntryRules.TryNormalizeCategoryName(input.Name, out name))
            errors["name"] = [$"category.name|{EntryRules.MaxCategoryNameLength}"];
        var slugSource = string.IsNullOrWhiteSpace(input.Slug) ? name : input.Slug;
        if (!EntryRules.TryNormalizeSlug(slugSource, out slug))
            errors["slug"] = [string.IsNullOrWhiteSpace(input.Slug)
                ? "category.slug_underivable"
                : "category.slug|32"];
        return errors.Count == 0;
    }

    private static ValidationProblem Conflict(CategoryWriteStatus status) => TypedResults.ValidationProblem(status switch
    {
        CategoryWriteStatus.NameTaken => new Dictionary<string, string[]> { ["name"] = ["category.name_taken"] },
        CategoryWriteStatus.ParentNotFound => new Dictionary<string, string[]> { ["parentId"] = ["category.parent_not_found"] },
        CategoryWriteStatus.Cycle => new Dictionary<string, string[]> { ["parentId"] = ["category.cycle"] },
        CategoryWriteStatus.TooDeep => new Dictionary<string, string[]> { ["parentId"] = [$"category.too_deep|{CategoryTree.MaxDepth}"] },
        _ => new Dictionary<string, string[]> { ["slug"] = ["category.slug_taken"] },
    });
}
