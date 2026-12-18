using System.Security.Claims;
using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.Entries;

public sealed class BlogOptions
{
    public const string Section = "Blog";
    /// <summary>Top-level entries (posts) may only be written by admins; anyone signed in may reply.</summary>
    public bool OnlyAdminsCanPost { get; set; } = true;
}

/// <summary>One set of endpoints for posts and comments alike: both are entries.</summary>
public static class EntryEndpoints
{
    public const int MaxPageSize = 50;

    public static void MapEntryEndpoints(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/entries").WithTags("Entries");
        g.MapGet("/", List);
        g.MapGet("/mine", ListMine).RequireAuthorization();
        g.MapGet("/{id}", Get);
        g.MapPost("/", Create).RequireAuthorization();
        g.MapPut("/{id}", Update).RequireAuthorization();
        g.MapDelete("/{id}", Delete).RequireAuthorization();

        app.MapGet("/api/tags", async (EntryService svc) => TypedResults.Ok(await svc.ListTagsAsync())).WithTags("Entries");
        app.MapGet("/api/search", Search).WithTags("Entries").RequireRateLimiting("search");
    }

    private static async Task<Results<Ok<PageDto<EntrySummaryDto>>, ValidationProblem>> List(
        EntryService svc, int? page, int? pageSize, string? tag, string? category, string? author)
    {
        if (!TryPaging(page, pageSize, out var p, out var s, out var problem)) return problem;
        string? normTag = null, normCategory = null;
        if (!string.IsNullOrWhiteSpace(tag) && !EntryRules.TryNormalizeTag(tag, out normTag!))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["tag"] = ["Invalid tag."] });
        if (!string.IsNullOrWhiteSpace(category) && !EntryRules.TryNormalizeSlug(category, out normCategory!))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["category"] = ["Invalid category."] });
        if (author is { Length: > 32 })
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["author"] = ["Invalid author."] });
        return TypedResults.Ok(await svc.ListAsync(p, s, normTag, normCategory, onlyAuthorId: null, authorName: author));
    }

    private static async Task<Results<Ok<PageDto<SearchHitDto>>, ValidationProblem>> Search(
        EntryService svc, string? q, int? page, int? pageSize)
    {
        if (!TryPaging(page, pageSize, out var p, out var s, out var problem)) return problem;
        if (q is { Length: > 200 })
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["q"] = ["Query is too long."] });
        return TypedResults.Ok(await svc.SearchAsync(q, p, s));
    }

    private static async Task<Results<Ok<PageDto<EntrySummaryDto>>, ValidationProblem>> ListMine(
        EntryService svc, ClaimsPrincipal user, int? page, int? pageSize)
    {
        if (!TryPaging(page, pageSize, out var p, out var s, out var problem)) return problem;
        return TypedResults.Ok(await svc.ListAsync(p, s, tag: null, category: null, onlyAuthorId: user.Id()));
    }

    private static async Task<Results<Ok<ThreadDto>, NotFound>> Get(string id, EntryService svc, ClaimsPrincipal user)
    {
        var thread = await svc.GetThreadAsync(id, ToViewer(user));
        return thread is null ? TypedResults.NotFound() : TypedResults.Ok(thread);
    }

    private static async Task<Results<Created<CreatedDto>, ValidationProblem, ProblemHttpResult>> Create(
        CreateEntryRequest req, EntryRepository repo, ClaimsPrincipal user, IOptions<BlogOptions> blog)
    {
        var isRoot = string.IsNullOrWhiteSpace(req.ParentId);
        if (isRoot && blog.Value.OnlyAdminsCanPost && !user.IsAdmin())
            return TypedResults.Problem("Only the blog owner can start a new post.", statusCode: StatusCodes.Status403Forbidden);
        if (!isRoot && !PublicId.IsValid(req.ParentId!.Trim()))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["parentId"] = ["Invalid parent id."] });

        if (!EntryRules.TryValidate(isRoot, req.Visibility, req.Category, req.Title, req.Body, req.Tags, req.FileIds, req.References,
                req.Protection, out var draft, out var errors))
            return TypedResults.ValidationProblem(errors);

        var (status, publicId) = await repo.CreateAsync(user.Id()!.Value, isRoot ? null : req.ParentId!.Trim(), draft);
        return status == EntryWriteStatus.Ok
            ? TypedResults.Created($"/api/entries/{publicId}", new CreatedDto(publicId!))
            : WriteProblem(status);
    }

    private static async Task<Results<NoContent, NotFound, ValidationProblem, ProblemHttpResult>> Update(
        string id, UpdateEntryRequest req, EntryRepository repo, ClaimsPrincipal user)
    {
        var existing = PublicId.IsValid(id) ? await repo.GetAsync(id) : null;
        if (existing is null || existing.IsDeleted) return TypedResults.NotFound();
        if (existing.AuthorId != user.Id())
            return TypedResults.Problem("Only the author can edit an entry.", statusCode: StatusCodes.Status403Forbidden);

        if (!EntryRules.TryValidate(existing.ParentId is null, req.Visibility, req.Category, req.Title, req.Body, req.Tags, req.FileIds,
                req.References, req.Protection, out var draft, out var errors))
            return TypedResults.ValidationProblem(errors);

        var status = await repo.UpdateAsync(existing.Id, existing.AuthorId, draft);
        return status switch
        {
            EntryWriteStatus.Ok => TypedResults.NoContent(),
            EntryWriteStatus.NotFound => TypedResults.NotFound(),
            _ => WriteProblem(status),
        };
    }

    private static async Task<Results<NoContent, NotFound, ProblemHttpResult>> Delete(
        string id, EntryRepository repo, ClaimsPrincipal user)
    {
        var existing = PublicId.IsValid(id) ? await repo.GetAsync(id) : null;
        if (existing is null || existing.IsDeleted) return TypedResults.NotFound();

        var viewerId = user.Id();
        var access = (await repo.GetChainAccessAsync([existing.Id], viewerId)).GetValueOrDefault(existing.Id, ChainAccess.Missing);
        if (access.PrivateBlocked) return TypedResults.NotFound();
        if (existing.AuthorId != viewerId && !user.IsAdmin())
            return TypedResults.Problem("Only the author or an admin can delete an entry.", statusCode: StatusCodes.Status403Forbidden);

        return await repo.DeleteAsync(existing.Id) ? TypedResults.NoContent() : TypedResults.NotFound();
    }

    private static ProblemHttpResult WriteProblem(EntryWriteStatus status) => status switch
    {
        EntryWriteStatus.ParentNotFound => TypedResults.Problem("The entry you are replying to does not exist.", statusCode: 422),
        EntryWriteStatus.ProtectedThread => TypedResults.Problem(
            "Replies in a protected thread must be protected (encrypted) or private.", statusCode: 422),
        EntryWriteStatus.InvalidFiles => TypedResults.Problem(
            "Files must be your own uploads, encrypted exactly when the entry is protected.", statusCode: 422),
        EntryWriteStatus.InvalidReferences => TypedResults.Problem(
            "Referenced entries must exist, be visible to you and not be this entry.", statusCode: 422),
        EntryWriteStatus.InvalidCategory => TypedResults.Problem("That category does not exist.", statusCode: 422),
        _ => TypedResults.Problem(statusCode: 500),
    };

    private static bool TryPaging(int? page, int? pageSize, out int p, out int s, out ValidationProblem problem)
    {
        p = page ?? 1;
        s = pageSize ?? 20;
        problem = null!;
        if (p >= 1 && p <= 10_000 && s >= 1 && s <= MaxPageSize) return true;
        problem = TypedResults.ValidationProblem(new Dictionary<string, string[]>
        {
            ["page"] = [$"page must be 1-10000 and pageSize 1-{MaxPageSize}."],
        });
        return false;
    }

    public static Viewer ToViewer(ClaimsPrincipal user) => user.Id() is { } id ? new Viewer(id, user.IsAdmin()) : Viewer.Anonymous;
}
