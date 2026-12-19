using System.Security.Claims;
using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Bytelog.Api.Entries;
using Dapper;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Bytelog.Api.Admin;

public sealed class AdminEntryRow
{
    public long InternalId { get; init; }
    public string Id { get; init; } = "";
    public string? RootId { get; init; }
    public bool IsReply { get; init; }
    public string Visibility { get; init; } = "";
    public string? Title { get; init; }
    public string? Snippet { get; init; }
    public string? CategoryName { get; init; }
    public string Username { get; init; } = "";
    public string? DisplayName { get; init; }
    public string AuthorKind { get; init; } = "";
    public string? Provider { get; init; }
    public string? Email { get; init; }
    public string? ClientIp { get; init; }
    public string? UserAgent { get; init; }
    public int Revision { get; init; }
    public long ReplyCount { get; init; }
    public DateTime CreatedAt { get; init; }
    public DateTime UpdatedAt { get; init; }
    public DateTime? DeletedAt { get; init; }
    public string? DeletedBy { get; init; }
    public DateTime? RestoredAt { get; init; }
}

/// <param name="Hidden">Someone else's private content: only metadata is shown, even to admins.</param>
/// <param name="DeletedAt">The deleted list: when the reply was deleted.</param>
/// <param name="DeletedBy">"author" or "admin"; null for a reply deleted before its content was kept (nothing to restore).</param>
/// <param name="Restored">An admin brought it back after it was deleted.</param>
public sealed record AdminEntryDto(
    string Id, string? RootId, bool IsReply, string Visibility, string? Title, string? Snippet, string? Category,
    AuthorDto Author, string? Email, string? ClientIp, string? UserAgent, int Revision, long ReplyCount,
    DateTime CreatedAt, DateTime UpdatedAt, bool Hidden, DateTime? DeletedAt = null, string? DeletedBy = null, bool Restored = false);

/// <summary>
/// A deleted reply as an admin reads it: its content (none when it is someone else's private reply the
/// admin may not read: <paramref name="Hidden"/>), who deleted it and when, and whether it can come back.
/// </summary>
/// <param name="Restorable">Its content was kept (replies deleted before that kept nothing).</param>
public sealed record DeletedEntryDto(
    EntryDto Entry, string? Email, DateTime DeletedAt, string? DeletedBy, string? DeletedByName, bool Restorable, bool Hidden);

public sealed record BulkDeleteInput(string[]? Ids);
public sealed record TagRenameInput(string? Name);
public sealed record AdminTagDto(string Name, long Uses);

public sealed record VisitDto(
    long Id, DateTime At, string Path, string? EntryTitle, string? Referrer, string? ClientIp, string? UserAgent,
    string? AcceptLanguage, string? User, bool IsBot);

public sealed record DailyStat(DateOnly Day, long Views, long Visitors);
public sealed record CountStat(string Label, string? Key, long Views);
public sealed record HourStat(int Hour, long Views);
public sealed record StatsDto(
    int Days, long Views, long Visitors, long TodayViews, long TodayVisitors, long BotViews,
    IReadOnlyList<DailyStat> Daily, IReadOnlyList<HourStat> Hourly,
    IReadOnlyList<CountStat> TopEntries, IReadOnlyList<CountStat> TopReferrers);

/// <summary>Admin pages: posts, comments, tags, access log and statistics.</summary>
public static class AdminEndpoints
{
    public static void MapAdminEndpoints(this RouteGroupBuilder admin)
    {
        admin.MapGet("/entries", ListEntries);
        admin.MapPost("/entries/delete", DeleteEntries);
        admin.MapGet("/entries/{id}/deleted", GetDeleted);
        admin.MapPost("/entries/{id}/restore", Restore);
        admin.MapGet("/tags", ListTags);
        admin.MapPut("/tags/{name}", RenameTag);
        admin.MapDelete("/tags/{name}", DeleteTag);
        admin.MapGet("/visits", ListVisits);
        admin.MapGet("/stats", Stats);
    }

    // ---- posts & comments ----------------------------------------------------------------------

    private static async Task<Ok<PageDto<AdminEntryDto>>> ListEntries(
        NpgsqlDataSource db, EntryRepository entries, ClaimsPrincipal user,
        string? kind, string? visibility, string? q, int? page, int? pageSize, bool? deleted)
    {
        var p = Math.Max(page ?? 1, 1);
        var size = Math.Clamp(pageSize ?? 30, 1, 100);
        // Posts, their comments, or the guestbook (its entries and their replies alike).
        var section = kind is "comments" or "guestbook" ? kind : "posts";
        var adminId = user.Id()!.Value;
        var vis = visibility is "public" or "unlisted" or "protected" or "private" ? visibility : null;
        var pattern = string.IsNullOrWhiteSpace(q) ? null : "%" + q.Trim().Replace(@"\", @"\\").Replace("%", @"\%").Replace("_", @"\_") + "%";
        // Deleted: replies deleted under a live post (a deleted post took its thread with it).
        var args = new { section, vis, pattern, adminId, deleted = deleted == true, offset = (p - 1) * size, limit = size };
        const string filter = """
            (CASE WHEN @deleted
                  THEN e.deleted_at IS NOT NULL AND e.parent_id IS NOT NULL
                       AND (SELECT r.deleted_at FROM entries r WHERE r.id = e.root_id) IS NULL
                  ELSE e.deleted_at IS NULL END)
            AND (CASE @section WHEN 'guestbook' THEN e.kind = 'guestbook'
                               WHEN 'comments' THEN e.kind = 'post' AND e.parent_id IS NOT NULL
                               ELSE e.kind = 'post' AND e.parent_id IS NULL END)
            AND (@vis::text IS NULL OR e.visibility = @vis::text)
            AND (@pattern::text IS NULL
                 OR u.username ILIKE @pattern::text OR u.display_name ILIKE @pattern::text
                 OR ((e.visibility <> 'private' OR e.author_id = @adminId OR e.kind = 'guestbook'
                      OR (e.parent_id IS NOT NULL AND (SELECT p.author_id FROM entries p WHERE p.id = e.root_id) = @adminId))
                     AND (coalesce(e.title, '') || ' ' || coalesce(e.body_text, e.body)) ILIKE @pattern::text))
            """;

        await using var conn = await db.OpenConnectionAsync();
        var rows = (await conn.QueryAsync<AdminEntryRow>($"""
            SELECT e.id AS internal_id, e.public_id AS id, rt.public_id AS root_id, e.parent_id IS NOT NULL AS is_reply,
                   e.visibility, coalesce(e.title, rt.title) AS title, left(coalesce(e.body_text, e.body), 200) AS snippet, c.name AS category_name,
                   u.username, u.display_name, u.kind AS author_kind, u.provider, u.email,
                   host(e.client_ip) AS client_ip,
                   (SELECT r.user_agent FROM entry_revisions r WHERE r.entry_id = e.id ORDER BY r.revision LIMIT 1) AS user_agent,
                   e.revision,
                   (SELECT count(*) FROM entries x WHERE x.parent_id = e.id AND x.deleted_at IS NULL) AS reply_count,
                   e.created_at, e.updated_at, e.deleted_at, e.deleted_by, e.restored_at
            FROM entries e
            JOIN users u ON u.id = e.author_id
            LEFT JOIN entries rt ON rt.id = e.root_id
            LEFT JOIN categories c ON c.id = e.category_id
            WHERE {filter}
            ORDER BY CASE WHEN @deleted THEN e.deleted_at END DESC NULLS LAST, e.created_at DESC, e.id DESC
            OFFSET @offset LIMIT @limit
            """, args)).AsList();
        var total = await conn.ExecuteScalarAsync<long>(
            $"SELECT count(*) FROM entries e JOIN users u ON u.id = e.author_id WHERE {filter}", args);

        // Admins see private content only where anyone would: their own, or private replies to their posts.
        // The guestbook is theirs to look after: its private entries show to admins.
        var access = await entries.GetChainAccessAsync(rows.Select(r => r.InternalId).ToList(), adminId, viewerIsAdmin: true);
        var items = rows.Select(r =>
        {
            var hidden = access.GetValueOrDefault(r.InternalId, ChainAccess.Missing).PrivateBlocked;
            var author = AuthorDto.Of(r.Username, r.DisplayName, null, r.AuthorKind, r.Provider, null, r.ClientIp);
            return new AdminEntryDto(r.Id, r.RootId, r.IsReply, r.Visibility,
                hidden ? null : r.Title, hidden || r.Visibility == "protected" ? null : r.Snippet, r.CategoryName,
                author, r.Email, r.ClientIp, r.UserAgent, r.Revision, r.ReplyCount, r.CreatedAt, r.UpdatedAt, hidden,
                r.DeletedAt, r.DeletedBy, r.RestoredAt is not null);
        }).ToList();
        return TypedResults.Ok(new PageDto<AdminEntryDto>(items, p, size, total));
    }

    private static async Task<Results<Ok<int>, ValidationProblem>> DeleteEntries(
        BulkDeleteInput input, EntryRepository entries, ClaimsPrincipal user)
    {
        var ids = (input.Ids ?? []).Where(PublicId.IsValid).Distinct().ToArray();
        if (ids.Length is 0 or > 100)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["ids"] = ["admin.bulk_ids|100"] });
        var deleted = 0;
        foreach (var id in ids)
            if (await entries.GetAsync(id) is { IsDeleted: false } e
                && await entries.DeleteAsync(e.Id, EntryRepository.DeletedByOf(e.AuthorId, user.Id()), user.Id()))
                deleted++;
        return TypedResults.Ok(deleted);
    }

    /// <summary>A deleted reply's content, for an admin to read before restoring it. 404 when its post is gone.</summary>
    private static async Task<Results<Ok<DeletedEntryDto>, NotFound>> GetDeleted(string id, EntryService svc, ClaimsPrincipal user)
    {
        var d = await svc.GetDeletedAsync(id, EntryEndpoints.ToViewer(user));
        return d is null ? TypedResults.NotFound() : TypedResults.Ok(d);
    }

    /// <summary>
    /// Brings back a deleted reply as it was, marked as restored by an admin. An ordinary, reversible
    /// moderation step (it shows what its author or an admin took down): no password asked again.
    /// </summary>
    private static async Task<Results<NoContent, NotFound, ProblemHttpResult>> Restore(
        string id, EntryRepository entries, ClaimsPrincipal user)
    {
        var e = PublicId.IsValid(id) ? await entries.GetAsync(id) : null;
        if (e is null || !e.IsDeleted || e.ParentId is null) return TypedResults.NotFound();
        if (e.RootPublicId is null || await entries.GetAsync(e.RootPublicId) is not { IsDeleted: false }) return TypedResults.NotFound();
        return await entries.RestoreAsync(e.Id, user.Id()!.Value) switch
        {
            EntryWriteStatus.Ok => TypedResults.NoContent(),
            EntryWriteStatus.RestoreStale => TypedResults.Problem("entry.restore_stale", statusCode: StatusCodes.Status409Conflict),
            _ => TypedResults.Problem("entry.not_restorable", statusCode: 422),
        };
    }

    // ---- tags ----------------------------------------------------------------------------------

    private static async Task<Ok<List<AdminTagDto>>> ListTags(NpgsqlDataSource db)
    {
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<AdminTagDto>("""
            SELECT t.name, count(e.id) AS uses
            FROM tags t
            LEFT JOIN entry_tags et ON et.tag_id = t.id
            LEFT JOIN entries e ON e.id = et.entry_id AND e.deleted_at IS NULL
            GROUP BY t.name ORDER BY uses DESC, t.name
            """);
        return TypedResults.Ok(rows.AsList());
    }

    /// <summary>Renames a tag; renaming onto an existing tag merges the two.</summary>
    private static async Task<Results<NoContent, NotFound, ValidationProblem>> RenameTag(
        string name, TagRenameInput input, NpgsqlDataSource db)
    {
        if (!EntryRules.TryNormalizeTag(input.Name, out var target))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["name"] = [$"tag.format|{EntryRules.MaxTagLength}"] });
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var from = await conn.ExecuteScalarAsync<long?>("SELECT id FROM tags WHERE name = @name FOR UPDATE", new { name }, tx);
        if (from is null) return TypedResults.NotFound();
        var to = await conn.ExecuteScalarAsync<long?>("SELECT id FROM tags WHERE name = @target FOR UPDATE", new { target }, tx);
        if (to is null)
        {
            await conn.ExecuteAsync("UPDATE tags SET name = @target WHERE id = @from", new { target, from }, tx);
        }
        else if (to != from)
        {
            await conn.ExecuteAsync("""
                INSERT INTO entry_tags (entry_id, tag_id, position)
                SELECT entry_id, @to, position FROM entry_tags WHERE tag_id = @from
                ON CONFLICT (entry_id, tag_id) DO NOTHING;
                DELETE FROM entry_tags WHERE tag_id = @from;
                DELETE FROM tags WHERE id = @from;
                """, new { from, to }, tx);
        }
        await tx.CommitAsync();
        return TypedResults.NoContent();
    }

    private static async Task<Results<NoContent, NotFound>> DeleteTag(string name, NpgsqlDataSource db)
    {
        await using var conn = await db.OpenConnectionAsync();
        var n = await conn.ExecuteAsync("""
            DELETE FROM entry_tags WHERE tag_id = (SELECT id FROM tags WHERE name = @name);
            DELETE FROM tags WHERE name = @name;
            """, new { name });
        return n > 0 ? TypedResults.NoContent() : TypedResults.NotFound();
    }

    // ---- access log & statistics ---------------------------------------------------------------

    private static async Task<Ok<PageDto<VisitDto>>> ListVisits(
        NpgsqlDataSource db, int? page, int? pageSize, bool? bots, string? ip, string? path)
    {
        var p = Math.Max(page ?? 1, 1);
        var size = Math.Clamp(pageSize ?? 50, 1, 200);
        var args = new { bots = bots ?? true, ip, path, offset = (p - 1) * size, limit = size };
        const string filter = """
            (@bots OR NOT v.is_bot)
            AND (@ip::text IS NULL OR host(v.client_ip) = @ip::text)
            AND (@path::text IS NULL OR v.path = @path::text)
            """;
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<VisitDto>($"""
            SELECT v.id, v.at, v.path,
                   CASE WHEN e.visibility = 'private' THEN NULL ELSE coalesce(e.title, rt.title) END AS entry_title,
                   v.referrer, host(v.client_ip) AS client_ip, v.user_agent, v.accept_language,
                   coalesce(u.display_name, u.username) AS "user", v.is_bot
            FROM visits v
            LEFT JOIN entries e ON e.id = v.entry_id
            LEFT JOIN entries rt ON rt.id = e.root_id
            LEFT JOIN users u ON u.id = v.user_id
            WHERE {filter}
            ORDER BY v.at DESC, v.id DESC
            OFFSET @offset LIMIT @limit
            """, args);
        var total = await conn.ExecuteScalarAsync<long>($"SELECT count(*) FROM visits v WHERE {filter}", args);
        return TypedResults.Ok(new PageDto<VisitDto>(rows.AsList(), p, size, total));
    }

    private static async Task<Ok<StatsDto>> Stats(NpgsqlDataSource db, HttpContext ctx, IOptions<StatsOptions> opt, int? days)
    {
        var d = Math.Clamp(days ?? 30, 1, 365);
        var tz = opt.Value.TimeZone;
        var host = ctx.Request.Host.Host;
        var args = new { days = d, tz, host };
        await using var conn = await db.OpenConnectionAsync();

        var daily = (await conn.QueryAsync<(DateTime Day, long Views, long Visitors)>("""
            WITH span AS (
                SELECT generate_series((now() AT TIME ZONE @tz)::date - (@days - 1), (now() AT TIME ZONE @tz)::date, interval '1 day')::date AS day
            )
            SELECT s.day, count(v.id) AS views, count(DISTINCT v.visitor_hash) AS visitors
            FROM span s
            LEFT JOIN visits v ON (v.at AT TIME ZONE @tz)::date = s.day AND NOT v.is_bot
            GROUP BY s.day ORDER BY s.day
            """, args)).Select(r => new DailyStat(DateOnly.FromDateTime(r.Day), r.Views, r.Visitors)).ToList();

        const string window = "v.at >= ((now() AT TIME ZONE @tz)::date - (@days - 1))::timestamp AT TIME ZONE @tz";
        var totals = await conn.QuerySingleAsync<(long Views, long Visitors, long Bots)>($"""
            SELECT count(*) FILTER (WHERE NOT v.is_bot), count(DISTINCT v.visitor_hash) FILTER (WHERE NOT v.is_bot),
                   count(*) FILTER (WHERE v.is_bot)
            FROM visits v WHERE {window}
            """, args);
        var hourly = (await conn.QueryAsync<(int Hour, long Views)>($"""
            SELECT extract(hour FROM v.at AT TIME ZONE @tz)::int AS hour, count(*) AS views
            FROM visits v WHERE {window} AND NOT v.is_bot GROUP BY 1
            """, args)).ToDictionary(x => x.Hour, x => x.Views);
        var topEntries = (await conn.QueryAsync<CountStat>($"""
            SELECT coalesce(e.title, rt.title, e.public_id) AS label, e.public_id AS key, count(*) AS views
            FROM visits v JOIN entries e ON e.id = v.entry_id LEFT JOIN entries rt ON rt.id = e.root_id
            WHERE {window} AND NOT v.is_bot AND e.deleted_at IS NULL AND e.visibility <> 'private' AND e.kind = 'post'
            GROUP BY 1, 2 ORDER BY views DESC LIMIT 10
            """, args)).AsList();
        var topReferrers = (await conn.QueryAsync<CountStat>($"""
            SELECT v.referrer_host AS label, NULL AS key, count(*) AS views
            FROM visits v
            WHERE {window} AND NOT v.is_bot AND v.referrer_host IS NOT NULL AND v.referrer_host <> @host
            GROUP BY 1 ORDER BY views DESC LIMIT 10
            """, args)).AsList();

        var today = daily[^1];
        return TypedResults.Ok(new StatsDto(d, totals.Views, totals.Visitors, today.Views, today.Visitors, totals.Bots,
            daily, Enumerable.Range(0, 24).Select(h => new HourStat(h, hourly.GetValueOrDefault(h))).ToList(),
            topEntries, topReferrers));
    }
}

public sealed class StatsOptions
{
    public const string Section = "Visits";
    public string TimeZone { get; set; } = "Asia/Seoul";
}
