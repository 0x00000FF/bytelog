using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Entries;

/// <param name="Slug">Optional; derived from the name when it can be.</param>
public sealed record CategoryInput(string? Name, string? Slug, int? Position);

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
    }

    private static async Task<Ok<List<CategoryDto>>> List(CategoryRepository repo) =>
        TypedResults.Ok((await repo.ListAsync()).Select(c => new CategoryDto(c.Slug, c.Name, c.Position, c.PostCount)).ToList());

    private static async Task<Results<Created<CategoryDto>, ValidationProblem>> Create(CategoryInput input, CategoryRepository repo)
    {
        if (!TryValidate(input, out var slug, out var name, out var errors)) return TypedResults.ValidationProblem(errors);
        var status = await repo.CreateAsync(slug, name, input.Position ?? 0);
        if (status != CategoryWriteStatus.Ok) return Conflict(status);
        return TypedResults.Created($"/api/categories/{Uri.EscapeDataString(slug)}", new CategoryDto(slug, name, input.Position ?? 0, 0));
    }

    private static async Task<Results<NoContent, NotFound, ValidationProblem>> Update(
        string slug, CategoryInput input, CategoryRepository repo)
    {
        if (!EntryRules.TryNormalizeSlug(slug, out var current)) return TypedResults.NotFound();
        if (!TryValidate(input, out var newSlug, out var name, out var errors)) return TypedResults.ValidationProblem(errors);
        return await repo.UpdateAsync(current, newSlug, name, input.Position ?? 0) switch
        {
            CategoryWriteStatus.Ok => TypedResults.NoContent(),
            CategoryWriteStatus.NotFound => TypedResults.NotFound(),
            var s => Conflict(s),
        };
    }

    private static async Task<Results<NoContent, NotFound>> Delete(string slug, CategoryRepository repo) =>
        EntryRules.TryNormalizeSlug(slug, out var s) && await repo.DeleteAsync(s) ? TypedResults.NoContent() : TypedResults.NotFound();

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
        if (input.Position is < -10_000 or > 10_000) errors["position"] = ["category.position|-10000|10000"];
        return errors.Count == 0;
    }

    private static ValidationProblem Conflict(CategoryWriteStatus status) => TypedResults.ValidationProblem(
        status == CategoryWriteStatus.NameTaken
            ? new Dictionary<string, string[]> { ["name"] = ["category.name_taken"] }
            : new Dictionary<string, string[]> { ["slug"] = ["category.slug_taken"] });
}
