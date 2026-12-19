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
    /// <summary>Replies one post update may re-encode (its whole thread when its protection changes).</summary>
    public const int MaxReplyRewrites = 5000;

    public const int MaxPageSize = 50;

    public static void MapEntryEndpoints(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/entries").WithTags("Entries");
        g.MapGet("/", List);
        g.MapGet("/mine", ListMine).RequireAuthorization();
        g.MapGet("/{id}", Get);
        g.MapPost("/", Create).RequireAuthorization();
        g.MapPost("/guest", CreateAsGuest).RequireRateLimiting("guest");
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
        CreateEntryRequest req, EntryRepository repo, ClaimsPrincipal user, IOptions<BlogOptions> blog, HttpContext ctx,
        Settings.SiteSettingsService settings, Auth.OAuthCredentialStore credentials)
    {
        var isRoot = string.IsNullOrWhiteSpace(req.ParentId);
        if (isRoot && blog.Value.OnlyAdminsCanPost && !user.IsAdmin())
            return TypedResults.Problem("Only the blog owner can start a new post.", statusCode: StatusCodes.Status403Forbidden);
        if (!isRoot && !user.IsAdmin() && !await MayCommentAsync(user, settings, credentials))
            return TypedResults.Problem("This kind of account cannot comment right now.", statusCode: StatusCodes.Status403Forbidden);
        if (!isRoot && !PublicId.IsValid(req.ParentId!.Trim()))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["parentId"] = ["Invalid parent id."] });

        if (!EntryRules.TryValidate(isRoot, req.Visibility, req.Category, req.Title, req.Body, req.Tags, req.FileIds, req.References,
                req.Protection, out var draft, out var errors))
            return TypedResults.ValidationProblem(errors);

        var (status, publicId) = await repo.CreateAsync(user.Id()!.Value, isRoot ? null : req.ParentId!.Trim(), draft,
            Http.RequestMeta.From(ctx));
        return status == EntryWriteStatus.Ok
            ? TypedResults.Created($"/api/entries/{publicId}", new CreatedDto(publicId!))
            : WriteProblem(status);
    }

    private static async Task<Results<NoContent, NotFound, ValidationProblem, ProblemHttpResult>> Update(
        string id, UpdateEntryRequest req, EntryRepository repo, ClaimsPrincipal user, HttpContext ctx)
    {
        var existing = PublicId.IsValid(id) ? await repo.GetAsync(id) : null;
        if (existing is null || existing.IsDeleted) return TypedResults.NotFound();
        if (existing.AuthorId != user.Id())
            return TypedResults.Problem("Only the author can edit an entry.", statusCode: StatusCodes.Status403Forbidden);

        if (!EntryRules.TryValidate(existing.ParentId is null, req.Visibility, req.Category, req.Title, req.Body, req.Tags, req.FileIds,
                req.References, req.Protection, out var draft, out var errors))
            return TypedResults.ValidationProblem(errors);

        var rewrites = new List<ReplyRewrite>();
        var replies = req.Replies ?? [];
        if (replies.Length > MaxReplyRewrites)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["replies"] = ["Too many replies."] });
        for (var i = 0; i < replies.Length; i++)
        {
            var r = replies[i];
            if (!PublicId.IsValid(r.Id) || r.Revision is not > 0)
                return TypedResults.ValidationProblem(new Dictionary<string, string[]> { [$"replies[{i}]"] = ["Invalid reply id or revision."] });
            if (!EntryRules.TryValidate(false, r.Visibility, null, r.Title, r.Body, r.Tags, r.FileIds, r.References, r.Protection,
                    out var replyDraft, out var replyErrors))
                return TypedResults.ValidationProblem(replyErrors.ToDictionary(kv => $"replies[{i}].{kv.Key}", kv => kv.Value));
            rewrites.Add(new ReplyRewrite(r.Id!, r.Revision.Value, replyDraft));
        }

        var status = await repo.UpdateAsync(existing.Id, existing.AuthorId, draft, Http.RequestMeta.From(ctx), rewrites);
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

    /// <summary>Members and SNS accounts comment only when an admin allows their kind (or provider).</summary>
    private static async Task<bool> MayCommentAsync(ClaimsPrincipal user, Settings.SiteSettingsService settings, Auth.OAuthCredentialStore credentials)
    {
        var s = await settings.GetCommentsAsync();
        return user.Kind() switch
        {
            "local" => s.AllowMembers,
            "external" => user.Provider() is { } p && s.Providers.Contains(p) && credentials.IsConfigured(p),
            _ => false,
        };
    }

    public sealed record GuestEntryRequest(
        string? ParentId, string? Name, string? Email, string? Visibility, string? Title, string? Body,
        EntryReferenceInput[]? References, ProtectionInput? Protection);

    /// <summary>
    /// A comment from someone without an account: a name and an email (never shown publicly).
    /// Guests cannot attach files or tags, and cannot edit or delete afterwards.
    /// </summary>
    private static async Task<Results<Created<CreatedDto>, ValidationProblem, ProblemHttpResult>> CreateAsGuest(
        GuestEntryRequest req, EntryRepository repo, UserRepository users, Settings.SiteSettingsService settings, HttpContext ctx)
    {
        if (!(await settings.GetCommentsAsync()).AllowGuests)
            return TypedResults.Problem("Guest comments are turned off.", statusCode: StatusCodes.Status403Forbidden);

        var errors = new Dictionary<string, string[]>();
        var name = Text.PlainText.Normalize(req.Name, singleLine: true);
        if (name.Length == 0 || Text.PlainText.Length(name) > 20) errors["name"] = ["Name is required (at most 20 characters)."];
        var email = req.Email?.Trim() ?? "";
        if (email.Length is 0 or > 254 || !System.Net.Mail.MailAddress.TryCreate(email, out var parsed) || parsed.Address != email)
            errors["email"] = ["A valid email address is required."];
        if (string.IsNullOrWhiteSpace(req.ParentId) || !PublicId.IsValid(req.ParentId.Trim()))
            errors["parentId"] = ["Guests can only reply."];
        if (req.Visibility is { } v && v != "public")
            errors["visibility"] = ["비회원 댓글은 공개로만 쓸 수 있습니다."];
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);

        if (!EntryRules.TryValidate(false, req.Visibility, null, req.Title, req.Body, null, null, req.References, req.Protection,
                out var draft, out var ruleErrors))
            return TypedResults.ValidationProblem(ruleErrors);

        var guestId = await users.CreateGuestAsync(name, email);
        var (status, publicId) = await repo.CreateAsync(guestId, req.ParentId!.Trim(), draft, Http.RequestMeta.From(ctx));
        return status == EntryWriteStatus.Ok
            ? TypedResults.Created($"/api/entries/{publicId}", new CreatedDto(publicId!))
            : WriteProblem(status);
    }

    private static ProblemHttpResult WriteProblem(EntryWriteStatus status) => status switch
    {
        EntryWriteStatus.ParentNotFound => TypedResults.Problem("The entry you are replying to does not exist.", statusCode: 422),
        EntryWriteStatus.ProtectedThread => TypedResults.Problem(
            "보호된 글의 댓글은 글의 비밀번호로 암호화해야 합니다.", statusCode: 422),
        EntryWriteStatus.UnprotectedThread => TypedResults.Problem(
            "보호되지 않은 글의 댓글은 암호화할 수 없습니다.", statusCode: 422),
        EntryWriteStatus.RepliesMustFollow => TypedResults.Problem(
            "글의 보호 설정이 바뀌면 모든 댓글을 함께 다시 저장해야 합니다.", statusCode: 422),
        EntryWriteStatus.InvalidReplyRewrite => TypedResults.Problem(
            "다시 저장할 댓글이 이 글의 댓글과 맞지 않습니다.", statusCode: 422),
        EntryWriteStatus.ReplyConflict => TypedResults.Problem(
            "그사이 댓글이 바뀌었습니다. 다시 시도해 주세요.", statusCode: 409),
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
