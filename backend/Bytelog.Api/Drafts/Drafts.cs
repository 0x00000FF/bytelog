using System.Security.Claims;
using System.Text.Json;
using System.Text.RegularExpressions;
using Bytelog.Api.Auth;
using Bytelog.Api.Text;
using Dapper;
using Microsoft.AspNetCore.Http.HttpResults;
using Npgsql;

namespace Bytelog.Api.Drafts;

public sealed record DraftInput(string? Target, string? Title, bool Sealed, JsonElement Data);
public sealed record DraftSummaryDto(Guid Id, string Target, string? Title, bool Sealed, DateTime UpdatedAt);
public sealed record DraftDto(Guid Id, string Target, string? Title, bool Sealed, JsonElement Data, DateTime UpdatedAt);

public sealed class DraftRow
{
    public Guid Id { get; init; }
    public string Target { get; init; } = "";
    public string? Title { get; init; }
    public bool Sealed { get; init; }
    public string Data { get; init; } = "";
    public DateTime UpdatedAt { get; init; }
}

public sealed class DraftRepository(NpgsqlDataSource db)
{
    public async Task<IReadOnlyList<DraftRow>> ListAsync(long userId, string? target)
    {
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<DraftRow>("""
            SELECT id, target, title, sealed, '' AS data, updated_at FROM drafts
            WHERE user_id = @userId AND (@target::text IS NULL OR target = @target::text)
            ORDER BY updated_at DESC
            """, new { userId, target });
        return rows.AsList();
    }

    public async Task<DraftRow?> GetAsync(long userId, Guid id)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<DraftRow>(
            "SELECT id, target, title, sealed, data::text AS data, updated_at FROM drafts WHERE id = @id AND user_id = @userId",
            new { id, userId });
    }

    public async Task<bool> ExistsAsync(long userId, string target)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<bool>(
            "SELECT EXISTS (SELECT 1 FROM drafts WHERE user_id = @userId AND target = @target)", new { userId, target });
    }

    public async Task<int> CountAsync(long userId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<int>("SELECT count(*)::int FROM drafts WHERE user_id = @userId", new { userId });
    }

    /// <summary>New drafts get a new id; reply/edit drafts replace the user's existing one for that target.</summary>
    public async Task<Guid> CreateAsync(long userId, string target, string? title, bool @sealed, string data)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<Guid>("""
            INSERT INTO drafts (id, user_id, target, title, sealed, data) VALUES (@id, @userId, @target, @title, @sealed, @data::jsonb)
            ON CONFLICT (user_id, target) WHERE target <> 'new'
            DO UPDATE SET title = excluded.title, sealed = excluded.sealed, data = excluded.data, updated_at = now()
            RETURNING id
            """, new { id = Guid.CreateVersion7(), userId, target, title, @sealed, data });
    }

    public async Task<DateTime?> UpdateAsync(long userId, Guid id, string? title, bool @sealed, string data)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<DateTime?>("""
            UPDATE drafts SET title = @title, sealed = @sealed, data = @data::jsonb, updated_at = now()
            WHERE id = @id AND user_id = @userId RETURNING updated_at
            """, new { id, userId, title, @sealed, data });
    }

    public async Task<bool> DeleteAsync(long userId, Guid id)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteAsync("DELETE FROM drafts WHERE id = @id AND user_id = @userId", new { id, userId }) == 1;
    }
}

/// <summary>
/// Drafts are private to their owner; the server stores the composer state without reading it, except
/// for the guestbook's (target "guestbook", or a reply in or an edit of a guestbook thread): those are
/// held to <see cref="Entries.GuestbookRules.CheckDraft"/> like the entries they become, the guestbook's
/// editor features included.
/// </summary>
public static partial class DraftEndpoints
{
    public const int MaxDataBytes = 1024 * 1024;
    public const int MaxDraftsPerUser = 100;

    public static void MapDraftEndpoints(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/drafts").WithTags("Drafts").RequireAuthorization();
        g.MapGet("/", List);
        g.MapGet("/{id:guid}", Get);
        g.MapPost("/", Create).RequireRateLimiting("draft");
        g.MapPut("/{id:guid}", Update).RequireRateLimiting("draft");
        g.MapDelete("/{id:guid}", Delete);
    }

    private static async Task<Ok<List<DraftSummaryDto>>> List(string? target, DraftRepository repo, ClaimsPrincipal user) =>
        TypedResults.Ok((await repo.ListAsync(user.Id()!.Value, target))
            .Select(d => new DraftSummaryDto(d.Id, d.Target, d.Title, d.Sealed, d.UpdatedAt)).ToList());

    private static async Task<Results<Ok<DraftDto>, NotFound>> Get(Guid id, DraftRepository repo, ClaimsPrincipal user)
    {
        var d = await repo.GetAsync(user.Id()!.Value, id);
        return d is null
            ? TypedResults.NotFound()
            : TypedResults.Ok(new DraftDto(d.Id, d.Target, d.Title, d.Sealed, JsonDocument.Parse(d.Data).RootElement.Clone(), d.UpdatedAt));
    }

    private static async Task<Results<Created<DraftSummaryDto>, ValidationProblem, ProblemHttpResult>> Create(
        DraftInput input, DraftRepository repo, ClaimsPrincipal user, Data.EntryRepository entries, Editor.EditorFeatureStore editorFeatures)
    {
        if (!TargetPattern().IsMatch(input.Target ?? ""))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["target"] = ["draft.target_invalid"] });
        if (!TryData(input, out var data, out var problem)) return problem!;
        if (await GuestbookProblemAsync(input.Target!, input, user, entries, editorFeatures) is { } refused) return refused;
        var userId = user.Id()!.Value;
        // Every draft counts, whatever it is for: a reply or edit draft replaces the one for its target,
        // but targets are only names here, and a new name is a new draft.
        if (await repo.CountAsync(userId) >= MaxDraftsPerUser && (input.Target == "new" || !await repo.ExistsAsync(userId, input.Target!)))
            return TypedResults.Problem($"draft.too_many|{MaxDraftsPerUser}", statusCode: StatusCodes.Status409Conflict);

        var title = Title(input.Title);
        var id = await repo.CreateAsync(userId, input.Target!, title, input.Sealed, data);
        return TypedResults.Created($"/api/drafts/{id}", new DraftSummaryDto(id, input.Target!, title, input.Sealed, DateTime.UtcNow));
    }

    private static async Task<Results<Ok<DraftSummaryDto>, NotFound, ValidationProblem, ProblemHttpResult>> Update(
        Guid id, DraftInput input, DraftRepository repo, ClaimsPrincipal user, Data.EntryRepository entries, Editor.EditorFeatureStore editorFeatures)
    {
        if (!TryData(input, out var data, out var problem)) return problem!;
        // The stored draft's target is the one that counts (an update keeps it).
        var stored = await repo.GetAsync(user.Id()!.Value, id);
        if (stored is null) return TypedResults.NotFound();
        if (await GuestbookProblemAsync(stored.Target, input, user, entries, editorFeatures) is { } refused) return refused;
        var title = Title(input.Title);
        var at = await repo.UpdateAsync(user.Id()!.Value, id, title, input.Sealed, data);
        return at is null ? TypedResults.NotFound() : TypedResults.Ok(new DraftSummaryDto(id, input.Target ?? "", title, input.Sealed, at.Value));
    }

    private static async Task<Results<NoContent, NotFound>> Delete(Guid id, DraftRepository repo, ClaimsPrincipal user) =>
        await repo.DeleteAsync(user.Id()!.Value, id) ? TypedResults.NoContent() : TypedResults.NotFound();

    /// <summary>Whether a target is the guestbook's: a new guestbook entry, or a reply in or an edit of a guestbook thread.</summary>
    private static async Task<bool> IsGuestbookTargetAsync(string target, Data.EntryRepository entries)
    {
        if (target == GuestbookTarget) return true;
        var colon = target.IndexOf(':');
        return colon > 0 && await entries.GetKindAsync(target[(colon + 1)..]) == Entries.EntryKinds.Guestbook;
    }

    private static async Task<ValidationProblem?> GuestbookProblemAsync(
        string target, DraftInput input, ClaimsPrincipal user, Data.EntryRepository entries, Editor.EditorFeatureStore editorFeatures)
    {
        if (!await IsGuestbookTargetAsync(target, entries)) return null;
        var error = Entries.GuestbookRules.CheckDraft(input.Data, input.Sealed, Entries.GuestbookEndpoints.MayAttach(user),
                await editorFeatures.GetAsync())
            ?? (PlainText.Normalize(input.Title, singleLine: true).Length > 0 ? "guestbook.title" : null);
        return error is null ? null : TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["data"] = [error] });
    }

    public const string GuestbookTarget = "guestbook";

    private static bool TryData(DraftInput input, out string data, out ProblemHttpResult? problem)
    {
        data = "";
        problem = null;
        if (input.Data.ValueKind != JsonValueKind.Object)
        {
            problem = TypedResults.Problem("draft.invalid", statusCode: StatusCodes.Status400BadRequest);
            return false;
        }
        data = input.Data.GetRawText();
        if (System.Text.Encoding.UTF8.GetByteCount(data) > MaxDataBytes)
        {
            problem = TypedResults.Problem("draft.too_large", statusCode: StatusCodes.Status413PayloadTooLarge);
            return false;
        }
        return true;
    }

    private static string? Title(string? raw)
    {
        var t = PlainText.Normalize(raw, singleLine: true);
        return t.Length == 0 ? null : t.Length > 200 ? t[..200] : t;
    }

    [GeneratedRegex("^(new|guestbook|(reply|edit):[A-Za-z0-9]{12})$")]
    private static partial Regex TargetPattern();
}
