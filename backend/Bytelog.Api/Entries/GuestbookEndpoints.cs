using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Serialization;
using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Entries;

/// <summary>
/// The guestbook: top-level entries of their own kind (<see cref="EntryKinds.Guestbook"/>) written by
/// the same people who may comment, under the same rules (members, SNS accounts and guests as the
/// admin allows; guests by name and email, limited per address). Replies, edits, deletion and history
/// go through the entry endpoints like any thread's; whatever is stored is held to
/// <see cref="GuestbookRules"/>. Closed by the admin, all of it is 404.
/// </summary>
public static class GuestbookEndpoints
{
    public static void MapGuestbookEndpoints(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/guestbook").WithTags("Guestbook");
        g.MapGet("/", List);
        g.MapPost("/", Create).RequireAuthorization().RequireRateLimiting("write");
        g.MapPost("/guest", CreateAsGuest).RequireRateLimiting("guest");
    }

    /// <summary>
    /// A new guestbook entry. Only a visibility and a body (a document) belong here; the other fields an
    /// entry has are named so that sending them is refused rather than ignored, and so is anything unknown.
    /// <see cref="Name"/> and <see cref="Email"/> are for guests.
    /// </summary>
    public sealed record GuestbookEntryRequest(
        string? Visibility,
        [property: JsonConverter(typeof(Docs.BodyJsonConverter))] string? Body,
        string? Format = null, string? Name = null, string? Email = null,
        string? Title = null, string? Category = null, string[]? Tags = null, Guid[]? FileIds = null,
        EntryReferenceInput[]? References = null, ProtectionInput? Protection = null, string? Lang = null, string[]? TranslateTo = null,
        string? ParentId = null, string? Captcha = null)
    {
        [JsonExtensionData] public Dictionary<string, JsonElement>? Extra { get; init; }
    }

    public static async Task<bool> IsOpenAsync(Settings.SiteSettingsService settings) => (await settings.GetCommentsAsync()).Guestbook;

    public static ProblemHttpResult Closed() => TypedResults.Problem("guestbook.disabled", statusCode: StatusCodes.Status404NotFound);

    /// <summary>Who may put pictures in: members (admins too) and SNS accounts. Guests never upload.</summary>
    public static bool MayAttach(ClaimsPrincipal user) => user.Id() is not null && user.Kind() is "local" or "external";

    /// <summary>A guestbook's picture that is not one says so in the guestbook's words.</summary>
    public static string? FileError(string? error, EntryDraft draft)
    {
        const string notImage = "doc.file_not_image";
        return error is not null && draft.IsGuestbook && error.StartsWith(notImage, StringComparison.Ordinal)
            ? "guestbook.not_image" + error[notImage.Length..]
            : error;
    }

    private static async Task<Results<Ok<PageDto<GuestbookItemDto>>, ValidationProblem, ProblemHttpResult>> List(
        EntryService svc, ClaimsPrincipal user, Settings.SiteSettingsService settings, int? page, int? pageSize)
    {
        if (!await IsOpenAsync(settings)) return Closed();
        if (!EntryEndpoints.TryPaging(page, pageSize, out var p, out var s, out var problem)) return problem;
        return TypedResults.Ok(await svc.ListGuestbookAsync(p, s, EntryEndpoints.ToViewer(user)));
    }

    /// <summary>Fields the request has no business sending, each refused by name.</summary>
    private static Dictionary<string, string[]> Strays(GuestbookEntryRequest req, bool guest)
    {
        var errors = new Dictionary<string, string[]>();
        foreach (var key in req.Extra?.Keys ?? Enumerable.Empty<string>()) errors[key] = ["guestbook.field"];
        if (!string.IsNullOrWhiteSpace(req.ParentId)) errors["parentId"] = ["guestbook.field"];
        if (!guest && (req.Name is not null || req.Email is not null)) errors[req.Name is not null ? "name" : "email"] = ["guestbook.field"];
        return errors;
    }

    private static async Task<Results<Created<CreatedDto>, ValidationProblem, ProblemHttpResult>> Create(
        GuestbookEntryRequest req, EntryRepository repo, ClaimsPrincipal user, HttpContext ctx,
        Settings.SiteSettingsService settings, OAuthCredentialStore credentials, Mail.EmailVerification verification, FileRepository files,
        Extensions.ExtensionStore extensions, Editor.EditorFeatureStore editorFeatures)
    {
        if (!await IsOpenAsync(settings)) return Closed();
        if (!await verification.MayWriteAsync(user.Id()!.Value, user.IsAdmin()))
            return TypedResults.Problem("email.unverified", statusCode: StatusCodes.Status403Forbidden);
        if (!user.IsAdmin() && !await EntryEndpoints.MayCommentAsync(user, settings, credentials))
            return TypedResults.Problem("comment.not_allowed", statusCode: StatusCodes.Status403Forbidden);
        if (Strays(req, guest: false) is { Count: > 0 } strays) return TypedResults.ValidationProblem(strays);

        if (!EntryRules.TryValidate(true, req.Visibility, req.Category, req.Title, req.Body, req.Tags, req.FileIds, req.References,
                req.Protection, out var draft, out var errors, req.Lang, req.TranslateTo, req.Format, EntryKinds.Guestbook, MayAttach(user),
                editor: await editorFeatures.GetAsync()))
            return TypedResults.ValidationProblem(errors);
        if (FileError(await Docs.DocFileCheck.CheckAsync(files, user.Id()!.Value, null, draft), draft) is { } fileError)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["body"] = [fileError] });
        if (await Extensions.PluginDocCheck.CheckAsync(extensions, draft) is { } pluginError)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["body"] = [pluginError] });

        var (status, publicId) = await repo.CreateAsync(user.Id()!.Value, null, draft, Http.RequestMeta.From(ctx));
        return status == EntryWriteStatus.Ok
            ? TypedResults.Created($"/api/entries/{publicId}", new CreatedDto(publicId!))
            : EntryEndpoints.WriteProblem(status);
    }

    /// <summary>A guest's entry: name and email (never shown), public, and no pictures or other files.</summary>
    private static async Task<Results<Created<CreatedDto>, ValidationProblem, ProblemHttpResult>> CreateAsGuest(
        GuestbookEntryRequest req, EntryRepository repo, UserRepository users, Settings.SiteSettingsService settings, HttpContext ctx,
        FileRepository files, Editor.EditorFeatureStore editorFeatures, Captcha.CaptchaVerifier captcha)
    {
        if (!await IsOpenAsync(settings)) return Closed();
        if (!(await settings.GetCommentsAsync()).AllowGuests)
            return TypedResults.Problem("guest.disabled", statusCode: StatusCodes.Status403Forbidden);
        if (Strays(req, guest: true) is { Count: > 0 } strays) return TypedResults.ValidationProblem(strays);
        var (name, email, errors) = EntryEndpoints.CheckGuest(req.Name, req.Email, req.Visibility);
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);

        if (!EntryRules.TryValidate(true, req.Visibility, req.Category, req.Title, req.Body, req.Tags, req.FileIds, req.References,
                req.Protection, out var draft, out var ruleErrors, req.Lang, req.TranslateTo, req.Format, EntryKinds.Guestbook, allowImages: false,
                editor: await editorFeatures.GetAsync()))
            return TypedResults.ValidationProblem(ruleErrors);
        if (await EntryEndpoints.GuestDocProblemAsync(files, draft) is { } docProblem) return docProblem;
        if (await captcha.CheckAsync(Captcha.CaptchaPlace.Guestbook, req.Captcha, ctx.RequestAborted) is { } captchaError)
            return EntryEndpoints.CaptchaProblem(captchaError);

        var guestId = await users.CreateGuestAsync(name, email);
        var (status, publicId) = await repo.CreateAsync(guestId, null, draft, Http.RequestMeta.From(ctx));
        return status == EntryWriteStatus.Ok
            ? TypedResults.Created($"/api/entries/{publicId}", new CreatedDto(publicId!))
            : EntryEndpoints.WriteProblem(status);
    }
}
