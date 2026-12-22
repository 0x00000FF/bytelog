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
        g.MapPost("/", Create).RequireAuthorization().RequireRateLimiting("write");
        g.MapPost("/guest", CreateAsGuest).RequireRateLimiting("guest");
        g.MapPut("/{id}", Update).RequireAuthorization().RequireRateLimiting("write");
        g.MapPut("/{id}/access", SetAccess).RequireAuthorization();
        g.MapDelete("/{id}", Delete).RequireAuthorization();

        app.MapGet("/api/tags", async (EntryService svc) => TypedResults.Ok(await svc.ListTagsAsync())).WithTags("Entries");
        app.MapGet("/api/search", Search).WithTags("Entries").RequireRateLimiting("search");
        app.MapGuestbookEndpoints();
    }

    private static async Task<Results<Ok<PageDto<EntrySummaryDto>>, ValidationProblem>> List(
        EntryService svc, ClaimsPrincipal user, int? page, int? pageSize, string? tag, string? category, string? author, string? lang)
    {
        if (!TryPaging(page, pageSize, out var p, out var s, out var problem)) return problem;
        string? normTag = null, normCategory = null;
        if (!string.IsNullOrWhiteSpace(tag) && !EntryRules.TryNormalizeTag(tag, out normTag!))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["tag"] = ["tag.invalid"] });
        if (!string.IsNullOrWhiteSpace(category) && !EntryRules.TryNormalizeSlug(category, out normCategory!))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["category"] = ["category.invalid"] });
        if (author is { Length: > 32 })
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["author"] = ["author.invalid"] });
        if (!string.IsNullOrEmpty(lang) && !(Langpacks.LangCode.TryNormalize(lang, out var listLang, out _) && listLang == lang))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["lang"] = ["translate.lang"] });
        return TypedResults.Ok(await svc.ListAsync(p, s, normTag, normCategory, onlyAuthorId: null, authorName: author,
            lang: string.IsNullOrEmpty(lang) ? null : lang, viewer: ToViewer(user)));
    }

    private static async Task<Results<Ok<PageDto<SearchHitDto>>, ValidationProblem>> Search(
        EntryService svc, string? q, int? page, int? pageSize)
    {
        if (!TryPaging(page, pageSize, out var p, out var s, out var problem)) return problem;
        if (q is { Length: > 200 })
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["q"] = ["search.query_too_long"] });
        return TypedResults.Ok(await svc.SearchAsync(q, p, s));
    }

    private static async Task<Results<Ok<PageDto<EntrySummaryDto>>, ValidationProblem>> ListMine(
        EntryService svc, ClaimsPrincipal user, int? page, int? pageSize)
    {
        if (!TryPaging(page, pageSize, out var p, out var s, out var problem)) return problem;
        return TypedResults.Ok(await svc.ListAsync(p, s, tag: null, category: null, onlyAuthorId: user.Id(), viewer: ToViewer(user)));
    }

    private static async Task<Results<Ok<ThreadDto>, NotFound, ProblemHttpResult>> Get(
        string id, EntryService svc, ClaimsPrincipal user, HttpContext ctx, AccessProofLimiter limiter, Settings.SiteSettingsService settings)
    {
        var proof = AccessProof.FromRequest(ctx.Request);
        if (proof is not null && limiter.IsBlocked(Http.ClientAddress.Key(ctx))) return AccessThrottled();
        var thread = await svc.GetThreadAsync(id, ToViewer(user), proof);
        if (proof is { Rejected: true }) limiter.RecordMiss(Http.ClientAddress.Key(ctx));
        // A closed guestbook is gone, its entries with it.
        if (thread is { Entry.Kind: EntryKinds.Guestbook } && !await GuestbookEndpoints.IsOpenAsync(settings)) return TypedResults.NotFound();
        return thread is null ? TypedResults.NotFound() : TypedResults.Ok(thread);
    }

    private static ProblemHttpResult AccessThrottled() =>
        TypedResults.Problem("entry.access_throttled", statusCode: StatusCodes.Status429TooManyRequests);

    /// <summary>
    /// A reply in a protected post's thread needs the post's access proof (its author and admins
    /// excepted). Null when the reply may be written.
    /// </summary>
    private static async Task<ProblemHttpResult?> CheckReplyAccessAsync(
        string parentId, EntryService svc, ClaimsPrincipal user, HttpContext ctx, AccessProofLimiter limiter)
    {
        var proof = AccessProof.FromRequest(ctx.Request);
        if (proof is not null && limiter.IsBlocked(Http.ClientAddress.Key(ctx))) return AccessThrottled();
        if (await svc.MayReplyAsync(parentId, ToViewer(user), proof)) return null;
        if (proof is { Rejected: true }) limiter.RecordMiss(Http.ClientAddress.Key(ctx));
        return TypedResults.Problem("entry.access_required", statusCode: StatusCodes.Status403Forbidden);
    }

    public sealed record AccessInput(string? AccessToken);

    /// <summary>
    /// The author sets the access proof of a protected post that has none (one protected before
    /// proofs existed): their browser sends it once they open the post with its password.
    /// </summary>
    private static async Task<Results<NoContent, NotFound, ValidationProblem, ProblemHttpResult>> SetAccess(
        string id, AccessInput input, EntryRepository repo, ClaimsPrincipal user)
    {
        var existing = PublicId.IsValid(id) ? await repo.GetAsync(id) : null;
        if (existing is null || existing.IsDeleted) return TypedResults.NotFound();
        if (existing.AuthorId != user.Id())
            return TypedResults.Problem("entry.edit_forbidden", statusCode: StatusCodes.Status403Forbidden);
        if (existing.ParentId is not null || existing.Vis != Visibility.Protected || !AccessProof.TryParse(input.AccessToken, out var token))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["accessToken"] = ["protection.invalid"] });
        return await repo.SetAccessHashAsync(existing.Id, existing.AuthorId, AccessProof.Hash(token))
            ? TypedResults.NoContent() : TypedResults.NotFound();
    }

    private static async Task<Results<Created<CreatedDto>, ValidationProblem, ProblemHttpResult>> Create(
        CreateEntryRequest req, EntryRepository repo, ClaimsPrincipal user, IOptions<BlogOptions> blog, HttpContext ctx,
        Settings.SiteSettingsService settings, Auth.OAuthCredentialStore credentials, Mail.EmailVerification verification,
        EntryService svc, AccessProofLimiter limiter, FileRepository files, Docs.EntryThumbnails thumbs, Extensions.ExtensionStore extensions,
        Editor.EditorFeatureStore editorFeatures)
    {
        var isRoot = string.IsNullOrWhiteSpace(req.ParentId);
        if (!await verification.MayWriteAsync(user.Id()!.Value, user.IsAdmin()))
            return TypedResults.Problem("email.unverified", statusCode: StatusCodes.Status403Forbidden);
        if (isRoot && (await settings.GetSiteAsync()).OnlyAdminsCanPost && !user.IsAdmin())
            return TypedResults.Problem("entry.owner_only", statusCode: StatusCodes.Status403Forbidden);
        if (!isRoot && !user.IsAdmin() && !await MayCommentAsync(user, settings, credentials))
            return TypedResults.Problem("comment.not_allowed", statusCode: StatusCodes.Status403Forbidden);
        if (!isRoot && !PublicId.IsValid(req.ParentId!.Trim()))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["parentId"] = ["reply.parent_invalid"] });
        // A reply takes its thread's kind: in a guestbook thread it is held to the guestbook's rules.
        var kind = isRoot ? EntryKinds.Post : await repo.GetKindAsync(req.ParentId!.Trim()) ?? EntryKinds.Post;
        if (kind == EntryKinds.Guestbook && !await GuestbookEndpoints.IsOpenAsync(settings)) return GuestbookEndpoints.Closed();

        if (!EntryRules.TryValidate(isRoot, req.Visibility, req.Category, req.Title, req.Body, req.Tags, req.FileIds, req.References,
                req.Protection, out var draft, out var errors, req.Lang, req.TranslateTo, req.Format, kind, GuestbookEndpoints.MayAttach(user),
                langs: await Langpacks.LangpackStore.PostLanguagesAsync(ctx), editor: await editorFeatures.GetAsync()))
            return TypedResults.ValidationProblem(errors);
        if (!EntryRules.TryValidatePublishAt(req.PublishAt, isRoot, draft, DateTime.UtcNow, out var publishAt, out errors))
            return TypedResults.ValidationProblem(errors);
        draft = draft with { PublishAt = publishAt };
        if (GuestbookEndpoints.FileError(await Docs.DocFileCheck.CheckAsync(files, user.Id()!.Value, null, draft), draft) is { } docFileError)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["body"] = [docFileError] });
        if (await Extensions.PluginDocCheck.CheckAsync(extensions, draft) is { } pluginError)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["body"] = [pluginError] });
        if (!isRoot && await CheckReplyAccessAsync(req.ParentId!.Trim(), svc, user, ctx, limiter) is { } denied) return denied;

        var (status, publicId) = await repo.CreateAsync(user.Id()!.Value, isRoot ? null : req.ParentId!.Trim(), draft,
            Http.RequestMeta.From(ctx));
        if (status == EntryWriteStatus.Ok && isRoot && draft.IsDoc) await thumbs.RefreshAsync(publicId!);
        return status == EntryWriteStatus.Ok
            ? TypedResults.Created($"/api/entries/{publicId}", new CreatedDto(publicId!))
            : WriteProblem(status);
    }

    private static async Task<Results<NoContent, NotFound, ValidationProblem, ProblemHttpResult>> Update(
        string id, UpdateEntryRequest req, EntryRepository repo, ClaimsPrincipal user, HttpContext ctx, FileRepository files,
        Docs.EntryThumbnails thumbs, Settings.SiteSettingsService settings, Extensions.ExtensionStore extensions,
        Editor.EditorFeatureStore editorFeatures)
    {
        var existing = PublicId.IsValid(id) ? await repo.GetAsync(id) : null;
        if (existing is null || existing.IsDeleted) return TypedResults.NotFound();
        if (existing.AuthorId != user.Id())
            return TypedResults.Problem("entry.edit_forbidden", statusCode: StatusCodes.Status403Forbidden);
        if (existing.IsGuestbook && !await GuestbookEndpoints.IsOpenAsync(settings)) return GuestbookEndpoints.Closed();
        // A guestbook thread is never protected, so its replies are never re-encoded with it.
        if (existing.IsGuestbook && req.Replies is { Length: > 0 })
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["replies"] = ["guestbook.replies"] });

        var editor = await editorFeatures.GetAsync();
        if (!EntryRules.TryValidate(existing.ParentId is null, req.Visibility, req.Category, req.Title, req.Body, req.Tags, req.FileIds,
                req.References, req.Protection, out var draft, out var errors, req.Lang, req.TranslateTo, req.Format,
                existing.Kind, GuestbookEndpoints.MayAttach(user), langs: await Langpacks.LangpackStore.PostLanguagesAsync(ctx), editor: editor))
            return TypedResults.ValidationProblem(errors);
        if (!EntryRules.TryValidatePublishAt(req.PublishAt, existing.ParentId is null, draft, DateTime.UtcNow, out var publishAt, out errors))
            return TypedResults.ValidationProblem(errors);
        draft = draft with { PublishAt = publishAt };
        if (GuestbookEndpoints.FileError(await Docs.DocFileCheck.CheckAsync(files, existing.AuthorId, existing.Id, draft), draft) is { } docFileError)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["body"] = [docFileError] });
        if (await Extensions.PluginDocCheck.CheckAsync(extensions, draft) is { } pluginError)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["body"] = [pluginError] });

        var rewrites = new List<ReplyRewrite>();
        var replies = req.Replies ?? [];
        if (replies.Length > MaxReplyRewrites)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["replies"] = ["thread.too_many_replies"] });
        // A reply keeps its format when its post re-encodes it: a comment's document stays a document,
        // held to the comments' features once it is plain.
        var replyFormats = replies.Length == 0 ? new Dictionary<string, string>()
            : await repo.GetFormatsAsync(replies.Select(r => r.Id).OfType<string>().Where(PublicId.IsValid).ToArray());
        for (var i = 0; i < replies.Length; i++)
        {
            var r = replies[i];
            if (!PublicId.IsValid(r.Id) || r.Revision is not > 0)
                return TypedResults.ValidationProblem(new Dictionary<string, string[]> { [$"replies[{i}]"] = ["thread.reply_invalid"] });
            if (!EntryRules.TryValidate(false, r.Visibility, null, r.Title, r.Body, r.Tags, r.FileIds, r.References, r.Protection,
                    out var replyDraft, out var replyErrors, format: replyFormats.GetValueOrDefault(r.Id!), editor: editor))
                return TypedResults.ValidationProblem(replyErrors.ToDictionary(kv => $"replies[{i}].{kv.Key}", kv => kv.Value));
            rewrites.Add(new ReplyRewrite(r.Id!, r.Revision.Value, replyDraft));
        }

        var status = await repo.UpdateAsync(existing.Id, existing.AuthorId, draft, Http.RequestMeta.From(ctx), rewrites, req.Republish);
        if (status == EntryWriteStatus.Ok && existing.ParentId is null && !existing.IsGuestbook) await thumbs.RefreshAsync(existing.Id);
        return status switch
        {
            EntryWriteStatus.Ok => TypedResults.NoContent(),
            EntryWriteStatus.NotFound => TypedResults.NotFound(),
            _ => WriteProblem(status),
        };
    }

    private static async Task<Results<NoContent, NotFound, ProblemHttpResult>> Delete(
        string id, EntryRepository repo, ClaimsPrincipal user, Docs.EntryThumbnails thumbs)
    {
        var existing = PublicId.IsValid(id) ? await repo.GetAsync(id) : null;
        if (existing is null || existing.IsDeleted) return TypedResults.NotFound();

        var viewerId = user.Id();
        var access = (await repo.GetChainAccessAsync([existing.Id], viewerId, viewerIsAdmin: user.IsAdmin()))
            .GetValueOrDefault(existing.Id, ChainAccess.Missing);
        if (access.PrivateBlocked) return TypedResults.NotFound();
        if (existing.AuthorId != viewerId && !user.IsAdmin())
            return TypedResults.Problem("entry.delete_forbidden", statusCode: StatusCodes.Status403Forbidden);

        // Its author withdrawing a reply leaves a mark in its place; an admin's removal leaves none.
        if (!await repo.DeleteAsync(existing.Id, EntryRepository.DeletedByOf(existing.AuthorId, viewerId), viewerId)) return TypedResults.NotFound();
        await thumbs.RefreshAsync(existing.Id);   // a deleted post keeps no picture of itself
        return TypedResults.NoContent();
    }

    /// <summary>Members and SNS accounts comment only when an admin allows their kind (or provider).</summary>
    internal static async Task<bool> MayCommentAsync(ClaimsPrincipal user, Settings.SiteSettingsService settings, Auth.OAuthCredentialStore credentials)
    {
        var s = await settings.GetCommentsAsync();
        return user.Kind() switch
        {
            "local" => s.AllowMembers,
            "external" => user.Provider() is { } p && s.Providers.Contains(p) && credentials.IsConfigured(p),
            _ => false,
        };
    }

    /// <param name="Format">"text" (the default), or "doc" (always, in a guestbook thread).</param>
    public sealed record GuestEntryRequest(
        string? ParentId, string? Name, string? Email, string? Visibility, string? Title,
        [property: System.Text.Json.Serialization.JsonConverter(typeof(Docs.BodyJsonConverter))] string? Body,
        EntryReferenceInput[]? References, ProtectionInput? Protection, string? Format = null, string? Captcha = null);

    /// <summary>
    /// A comment from someone without an account: a name and an email (never shown publicly).
    /// Guests cannot attach files or tags, and cannot edit or delete afterwards. A guest's document
    /// shows no files (no pictures either), whatever the comments' features.
    /// </summary>
    private static async Task<Results<Created<CreatedDto>, ValidationProblem, ProblemHttpResult>> CreateAsGuest(
        GuestEntryRequest req, EntryRepository repo, UserRepository users, Settings.SiteSettingsService settings, HttpContext ctx,
        EntryService svc, AccessProofLimiter limiter, FileRepository files, Editor.EditorFeatureStore editorFeatures,
        Captcha.CaptchaVerifier captcha)
    {
        if (!(await settings.GetCommentsAsync()).AllowGuests)
            return TypedResults.Problem("guest.disabled", statusCode: StatusCodes.Status403Forbidden);

        var (name, email, errors) = CheckGuest(req.Name, req.Email, req.Visibility);
        if (string.IsNullOrWhiteSpace(req.ParentId) || !PublicId.IsValid(req.ParentId.Trim()))
            errors["parentId"] = ["guest.reply_only"];
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);
        var kind = await repo.GetKindAsync(req.ParentId!.Trim()) ?? EntryKinds.Post;
        if (kind == EntryKinds.Guestbook && !await GuestbookEndpoints.IsOpenAsync(settings)) return GuestbookEndpoints.Closed();

        // Guests attach nothing: no pictures in a document either.
        if (!EntryRules.TryValidate(false, req.Visibility, null, req.Title, req.Body, null, null, req.References, req.Protection,
                out var draft, out var ruleErrors, format: req.Format, kind: kind, allowImages: false, editor: await editorFeatures.GetAsync()))
            return TypedResults.ValidationProblem(ruleErrors);
        if (await GuestDocProblemAsync(files, draft) is { } docProblem) return docProblem;
        if (await CheckReplyAccessAsync(req.ParentId!.Trim(), svc, ctx.User, ctx, limiter) is { } denied)
            return denied;
        var place = kind == EntryKinds.Guestbook ? Captcha.CaptchaPlace.Guestbook : Captcha.CaptchaPlace.Comments;
        if (await captcha.CheckAsync(place, req.Captcha, ctx.RequestAborted) is { } captchaError) return CaptchaProblem(captchaError);

        var guestId = await users.CreateGuestAsync(name, email);
        var (status, publicId) = await repo.CreateAsync(guestId, req.ParentId!.Trim(), draft, Http.RequestMeta.From(ctx));
        return status == EntryWriteStatus.Ok
            ? TypedResults.Created($"/api/entries/{publicId}", new CreatedDto(publicId!))
            : WriteProblem(status);
    }

    /// <summary>A challenge not passed: a wrong or missing answer, or a provider that could not be asked.</summary>
    internal static Results<Created<CreatedDto>, ValidationProblem, ProblemHttpResult> CaptchaProblem(string code) =>
        code == "captcha.unavailable"
            ? TypedResults.Problem(code, statusCode: StatusCodes.Status503ServiceUnavailable)
            : TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["captcha"] = [code] });

    /// <summary>
    /// A guest's document: no file is theirs (they upload none), and the link previews it shows must exist.
    /// Null when it may be stored.
    /// </summary>
    internal static async Task<ValidationProblem?> GuestDocProblemAsync(FileRepository files, EntryDraft draft)
    {
        if (!draft.IsDoc || draft.Encrypted) return null;
        if (draft.DocFiles is { Count: > 0 } shown) return Body($"doc.file|{shown[0].Path}");
        return await Docs.DocFileCheck.CheckAsync(files, authorId: 0, entryId: null, draft) is { } error ? Body(error) : null;

        static ValidationProblem Body(string code) => TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["body"] = [code] });
    }

    /// <summary>A guest's name and email, and their visibility (public only), with what is wrong with them.</summary>
    internal static (string Name, string Email, Dictionary<string, string[]> Errors) CheckGuest(string? rawName, string? rawEmail, string? visibility)
    {
        var errors = new Dictionary<string, string[]>();
        var name = Text.PlainText.Normalize(rawName, singleLine: true);
        if (name.Length == 0 || Text.PlainText.Length(name) > 20) errors["name"] = ["guest.name|20"];
        var email = rawEmail?.Trim() ?? "";
        if (email.Length is 0 or > 254 || !System.Net.Mail.MailAddress.TryCreate(email, out var parsed) || parsed.Address != email)
            errors["email"] = ["guest.email"];
        if (visibility is { } v && v != "public")
            errors["visibility"] = ["guest.visibility"];
        return (name, email, errors);
    }

    internal static ProblemHttpResult WriteProblem(EntryWriteStatus status) => status switch
    {
        EntryWriteStatus.ParentNotFound => TypedResults.Problem("reply.parent_missing", statusCode: 422),
        EntryWriteStatus.ProtectedThread => TypedResults.Problem("thread.protected", statusCode: 422),
        EntryWriteStatus.UnprotectedThread => TypedResults.Problem("thread.unprotected", statusCode: 422),
        EntryWriteStatus.RepliesMustFollow => TypedResults.Problem("thread.replies_must_follow", statusCode: 422),
        EntryWriteStatus.InvalidReplyRewrite => TypedResults.Problem("thread.reply_mismatch", statusCode: 422),
        EntryWriteStatus.ReplyConflict => TypedResults.Problem("thread.reply_conflict", statusCode: 409),
        EntryWriteStatus.InvalidFiles => TypedResults.Problem("file.not_allowed", statusCode: 422),
        EntryWriteStatus.InvalidReferences => TypedResults.Problem("reference.not_allowed", statusCode: 422),
        EntryWriteStatus.InvalidCategory => TypedResults.Problem("category.not_found", statusCode: 422),
        EntryWriteStatus.KindMismatch => TypedResults.Problem("guestbook.kind_mismatch", statusCode: 422),
        _ => TypedResults.Problem(statusCode: 500),
    };

    internal static bool TryPaging(int? page, int? pageSize, out int p, out int s, out ValidationProblem problem)
    {
        p = page ?? 1;
        s = pageSize ?? 20;
        problem = null!;
        if (p >= 1 && p <= 10_000 && s >= 1 && s <= MaxPageSize) return true;
        problem = TypedResults.ValidationProblem(new Dictionary<string, string[]>
        {
            ["page"] = [$"page.invalid|10000|{MaxPageSize}"],
        });
        return false;
    }

    public static Viewer ToViewer(ClaimsPrincipal user) => user.Id() is { } id ? new Viewer(id, user.IsAdmin()) : Viewer.Anonymous;
}
