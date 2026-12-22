using System.Security.Claims;
using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Bytelog.Api.Entries;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Revisions;

public sealed record RevisionSummaryDto(int Revision, DateTime CreatedAt, string Editor, bool Current);

public sealed record RevisionDto(
    int Revision, DateTime CreatedAt, string Editor, bool Current,
    string Visibility, string? Category, string? Title, string Body, IReadOnlyList<string> Tags,
    IReadOnlyList<FileDto> Files, IReadOnlyList<ReferenceDto> References, ProtectionDto? Protection, string Format = "text");

/// <summary>History of an entry (post or reply alike). Only its author can see or restore it.</summary>
public static class RevisionEndpoints
{
    public static void MapRevisionEndpoints(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/entries/{id}/revisions").WithTags("Revisions").RequireAuthorization();
        g.MapGet("/", List);
        g.MapGet("/{revision:int}", Get);
        g.MapPost("/{revision:int}/restore", Restore).RequireRateLimiting("write");
    }

    private static async Task<EntryRow?> OwnEntryAsync(string id, EntryRepository entries, ClaimsPrincipal user)
    {
        if (!PublicId.IsValid(id)) return null;
        var e = await entries.GetAsync(id);
        if (e is not { IsDeleted: false } || e.AuthorId != user.Id()) return null;
        // A reply under a deleted post is gone with it, history included.
        var access = (await entries.GetChainAccessAsync([e.Id], user.Id())).GetValueOrDefault(e.Id, ChainAccess.Missing);
        return access.PrivateBlocked ? null : e;
    }

    private static async Task<Results<Ok<List<RevisionSummaryDto>>, NotFound>> List(
        string id, EntryRepository entries, RevisionRepository revisions, ClaimsPrincipal user)
    {
        var e = await OwnEntryAsync(id, entries, user);
        if (e is null) return TypedResults.NotFound();
        var current = await entries.LoadContentAsync(e.Id);
        var rows = await revisions.ListAsync(e.Id);
        // Entries from before history existed have only their current version.
        var list = rows.Count > 0
            ? rows.Select(r => new RevisionSummaryDto(r.Revision, r.CreatedAt, r.Editor, r.Revision == current!.Revision)).ToList()
            : [new RevisionSummaryDto(current!.Revision, current.UpdatedAt, e.AuthorUsername, true)];
        return TypedResults.Ok(list);
    }

    private static async Task<Results<Ok<RevisionDto>, NotFound>> Get(
        string id, int revision, EntryRepository entries, RevisionRepository revisions, FileRepository files, ClaimsPrincipal user,
        Extensions.ExtensionStore extensions)
    {
        var e = await OwnEntryAsync(id, entries, user);
        if (e is null) return TypedResults.NotFound();
        var current = (await entries.LoadContentAsync(e.Id))!;

        RevisionContent content;
        DateTime at;
        string editor;
        if (revision == current.Revision)
        {
            // The latest version is the entry itself: no replay.
            (content, at, editor) = (current.Content, current.UpdatedAt, e.AuthorUsername);
        }
        else
        {
            var r = await revisions.GetAsync(e.Id, revision);
            if (r is null) return TypedResults.NotFound();
            (content, at, editor) = (r.Value.Content, r.Value.Row.CreatedAt, r.Value.Row.Editor);
        }

        var fileDtos = new List<FileDto>();
        foreach (var fid in content.FileIds)
            if (await files.GetAsync(fid) is { } f)
                fileDtos.Add(new FileDto(f.Id, f.FileName, f.ContentType, f.SizeBytes, f.Encrypted, EntryService.FileUrl(f.Id)));

        var refs = content.References.Select(r => new ReferenceDto(r.Kind, EntryId: r.EntryId, Label: r.Label,
            Authors: r.Authors, Title: r.Title, Date: r.Date, Publisher: r.Publisher, Volume: r.Volume, Issue: r.Issue,
            PageStart: r.PageStart, PageEnd: r.PageEnd, Doi: r.Doi, Url: r.Url)).ToList();
        var protection = content.Protection is { } p
            ? new ProtectionDto(EntryService.Kdf, EntryService.Cipher, p.Iterations, p.Salt, p.Iv, p.Ciphertext)
            : null;

        // Plugin blocks whose data no longer fits the installed plugin go out marked stale (not a protected body: ciphertext).
        var body = protection is null && content.Format == Docs.BodyFormats.Doc
            ? await Extensions.PluginDocMarker.MarkAsync(extensions, content.Body, Extensions.SchemaBudget.ForDocument())
            : content.Body;
        return TypedResults.Ok(new RevisionDto(revision, at, editor, revision == current.Revision,
            content.Visibility, content.Category, content.Title, body, content.Tags, fileDtos, refs, protection, content.Format));
    }

    /// <summary>Makes an old revision current again, as a new revision. It is validated like any edit.</summary>
    private static async Task<Results<NoContent, NotFound, ValidationProblem, ProblemHttpResult>> Restore(
        string id, int revision, EntryRepository entries, RevisionRepository revisions, ClaimsPrincipal user, HttpContext ctx,
        FileRepository files, Docs.EntryThumbnails thumbs, Settings.SiteSettingsService settings, Extensions.ExtensionStore extensions,
        Editor.EditorFeatureStore editorFeatures)
    {
        var e = await OwnEntryAsync(id, entries, user);
        if (e is null) return TypedResults.NotFound();
        if (e.IsGuestbook && !await GuestbookEndpoints.IsOpenAsync(settings)) return GuestbookEndpoints.Closed();
        var r = await revisions.GetAsync(e.Id, revision);
        if (r is null) return TypedResults.NotFound();
        var c = r.Value.Content;

        var refs = c.References.Select(x => new EntryReferenceInput(x.Kind, x.EntryId, x.Label, x.Authors, x.Title, x.Date,
            x.Publisher, x.Volume, x.Issue, x.PageStart, x.PageEnd, x.Doi, x.Url)).ToArray();
        var protection = c.Protection is { } p ? new ProtectionInput(p.Iterations, p.Salt, p.Iv, p.Ciphertext) : null;
        // The post keeps its language settings; translations follow the restored text. An old
        // version that was protected cannot be translated, so then it asks for none.
        var translateTo = c.Protection is null ? e.TranslateTo : [];
        // A document's files are the ones it shows (a revision records them too): a guestbook entry,
        // whose only files are its pictures, is restored from its body alone, held to the guestbook's rules.
        if (!EntryRules.TryValidate(e.ParentId is null, c.Visibility, c.Category, c.Title, c.Body, c.Tags.ToArray(),
                e.IsGuestbook && c.Format == Docs.BodyFormats.Doc ? null : c.FileIds.ToArray(), refs, protection, out var draft, out var errors,
                e.Lang, translateTo, c.Format, e.Kind, GuestbookEndpoints.MayAttach(user),
                langs: await Langpacks.LangpackStore.PostLanguagesAsync(ctx, e.Lang), editor: await editorFeatures.GetAsync()))
            return TypedResults.ValidationProblem(errors);
        if (GuestbookEndpoints.FileError(await Docs.DocFileCheck.CheckAsync(files, e.AuthorId, e.Id, draft), draft) is { } docFileError)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["body"] = [docFileError] });
        if (await Extensions.PluginDocCheck.CheckAsync(extensions, draft) is { } pluginError)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["body"] = [pluginError] });

        // A scheduled post stays scheduled while the restored version is private too.
        if (draft.Visibility == Visibility.Private && e.PublishAt is { } at && at > DateTime.UtcNow) draft = draft with { PublishAt = at };
        var status = await entries.UpdateAsync(e.Id, e.AuthorId, draft, Http.RequestMeta.From(ctx));
        if (status == EntryWriteStatus.Ok && e.ParentId is null && !e.IsGuestbook) await thumbs.RefreshAsync(e.Id);
        return status switch
        {
            EntryWriteStatus.Ok => TypedResults.NoContent(),
            EntryWriteStatus.NotFound => TypedResults.NotFound(),
            _ => TypedResults.Problem("revision.not_restorable", statusCode: 422),
        };
    }
}
