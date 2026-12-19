using System.Text.Json;
using System.Text.RegularExpressions;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Csp;

/// <summary>
/// One violation as it is kept: the directive, the blocked origin (or inline / eval / wasm-eval),
/// the page's path and the origin of the script that caused it. Never full URLs or query strings.
/// </summary>
public sealed record CspViolation(string Directive, string Blocked, string? DocumentPath, string? SourceOrigin);

/// <summary>
/// Reads violation reports in both formats browsers send: report-uri's application/csp-report
/// (<c>{"csp-report": {...}}</c>) and the Reporting API's application/reports+json (an array of
/// <c>{"type": "csp-violation", "body": {...}}</c>). Anything else, browser-extension noise
/// included, comes out as nothing.
/// </summary>
public static partial class CspReportParser
{
    public const int MaxBytes = 16 * 1024;
    public const int MaxPerRequest = 20;
    private const int MaxPath = 300;

    [GeneratedRegex("^[a-z][a-z-]{0,39}$")]
    private static partial Regex DirectiveRx();

    public static bool IsReportContentType(string? contentType)
    {
        var mt = contentType?.Split(';')[0].Trim().ToLowerInvariant();
        return mt is "application/csp-report" or "application/reports+json" or "application/json";
    }

    /// <param name="siteHost">
    /// The site's host name when it is known: a report about a page anywhere else is dropped. The
    /// endpoint is open to anyone, and the admin can add a reported origin to the policy with one
    /// click, so at least a report has to be about this site's own page.
    /// </param>
    public static IReadOnlyList<CspViolation> Parse(ReadOnlySpan<byte> body, string? siteHost = null)
    {
        if (body.Length is 0 or > MaxBytes) return [];
        try
        {
            using var doc = JsonDocument.Parse(body.ToArray(), new JsonDocumentOptions { MaxDepth = 16 });
            var found = new List<CspViolation>();
            var root = doc.RootElement;
            if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty("csp-report", out var legacy))
                Add(found, legacy, siteHost);
            else if (root.ValueKind == JsonValueKind.Array)
            {
                foreach (var report in root.EnumerateArray().Take(MaxPerRequest))
                    AddReport(found, report, siteHost);
            }
            else if (root.ValueKind == JsonValueKind.Object)
                AddReport(found, root, siteHost);
            return found;
        }
        catch (JsonException)
        {
            return [];
        }
    }

    private static void AddReport(List<CspViolation> found, JsonElement report, string? siteHost)
    {
        if (report.ValueKind == JsonValueKind.Object && Str(report, "type") == "csp-violation" && report.TryGetProperty("body", out var body))
            Add(found, body, siteHost);
    }

    private static void Add(List<CspViolation> found, JsonElement r, string? siteHost)
    {
        if (r.ValueKind != JsonValueKind.Object || found.Count >= MaxPerRequest) return;
        var directive = (Str(r, "effectiveDirective") ?? Str(r, "effective-directive")
                         ?? (Str(r, "violatedDirective") ?? Str(r, "violated-directive"))?.Split(' ')[0])?.Trim().ToLowerInvariant();
        if (directive is null || !DirectiveRx().IsMatch(directive)) return;

        var document = Str(r, "documentURL") ?? Str(r, "document-uri");
        var source = Str(r, "sourceFile") ?? Str(r, "source-file");
        // Pages and scripts of browser extensions are not the site's business.
        if (IsExtension(document) || IsExtension(source)) return;
        if (siteHost is not null && !(Uri.TryCreate(document, UriKind.Absolute, out var page)
                                      && string.Equals(page.IdnHost, siteHost, StringComparison.OrdinalIgnoreCase))) return;

        var blocked = Blocked(Str(r, "blockedURL") ?? Str(r, "blocked-uri"));
        if (blocked is null) return;
        found.Add(new(directive, blocked, PathOf(document), Origin(source)));
    }

    private static string? Str(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    /// <summary>inline / eval / wasm-eval as they are; a URL as its origin; anything else (data:, about:, extensions) null.</summary>
    public static string? Blocked(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var v = raw.Trim();
        if (CspRules.Keywords.Contains(v, StringComparer.OrdinalIgnoreCase)) return v.ToLowerInvariant();
        return Origin(v);
    }

    /// <summary>scheme://host[:port] of an http(s) or ws(s) URL, null for anything else.</summary>
    public static string? Origin(string? url)
    {
        if (string.IsNullOrEmpty(url) || url.Length > 4096 || !Uri.TryCreate(url, UriKind.Absolute, out var u)) return null;
        if (u.Scheme is not ("http" or "https" or "ws" or "wss") || string.IsNullOrEmpty(u.Host)) return null;
        var host = u.HostNameType == UriHostNameType.IPv6 ? $"[{u.IdnHost.Trim('[', ']')}]" : u.IdnHost.ToLowerInvariant();
        var origin = u.IsDefaultPort ? $"{u.Scheme}://{host}" : $"{u.Scheme}://{host}:{u.Port}";
        return origin.Length <= CspRules.MaxLength ? origin : null;
    }

    /// <summary>The path of the page, without query or fragment.</summary>
    public static string? PathOf(string? url)
    {
        if (string.IsNullOrEmpty(url) || url.Length > 4096 || !Uri.TryCreate(url, UriKind.Absolute, out var u)) return null;
        if (u.Scheme is not ("http" or "https")) return null;
        var path = u.AbsolutePath;
        return path.Length <= MaxPath ? path : path[..MaxPath];
    }

    private static bool IsExtension(string? url)
    {
        if (string.IsNullOrEmpty(url)) return false;
        var colon = url.IndexOf(':');
        if (colon <= 0) return false;
        var scheme = url[..colon].ToLowerInvariant();
        return scheme.EndsWith("-extension", StringComparison.Ordinal) || scheme is "chrome" or "resource" or "moz-chrome";
    }
}

/// <summary>A row of the admin's report list: one (directive, blocked) pair and how often it happened.</summary>
/// <param name="Target">The editable directive "allow" adds the origin to; null when it cannot be added.</param>
public sealed record CspReportDto(
    long Id, string Directive, string Blocked, long Count, DateTime FirstSeen, DateTime LastSeen,
    string? DocumentPath, string? SourceOrigin, string? Target);

/// <summary>Violation reports, aggregated per (directive, blocked) and capped at <see cref="MaxRows"/>.</summary>
public sealed class CspReportRepository(NpgsqlDataSource db)
{
    public const int MaxRows = 500;

    private sealed class Row
    {
        public long Id { get; init; }
        public string Directive { get; init; } = "";
        public string Blocked { get; init; } = "";
        public long Count { get; init; }
        public DateTime FirstSeen { get; init; }
        public DateTime LastSeen { get; init; }
        public string? DocumentPath { get; init; }
        public string? SourceOrigin { get; init; }
    }

    private static CspReportDto ToDto(Row r) =>
        new(r.Id, r.Directive, r.Blocked, r.Count, r.FirstSeen, r.LastSeen, r.DocumentPath, r.SourceOrigin,
            CspRules.Keywords.Contains(r.Blocked) ? null : CspRules.TargetOf(r.Directive));

    public async Task RecordAsync(IReadOnlyList<CspViolation> violations)
    {
        if (violations.Count == 0) return;
        await using var conn = await db.OpenConnectionAsync();
        var added = false;
        foreach (var v in violations)
        {
            added |= await conn.ExecuteScalarAsync<bool>("""
                INSERT INTO csp_reports (directive, blocked, document_path, source_origin)
                VALUES (@Directive, @Blocked, @DocumentPath, @SourceOrigin)
                ON CONFLICT (directive, blocked) DO UPDATE SET
                    count = csp_reports.count + 1,
                    last_seen = now(),
                    document_path = coalesce(excluded.document_path, csp_reports.document_path),
                    source_origin = coalesce(excluded.source_origin, csp_reports.source_origin)
                RETURNING xmax = 0
                """, v);
        }
        if (added)
            await conn.ExecuteAsync("""
                DELETE FROM csp_reports WHERE id IN (
                    SELECT id FROM csp_reports ORDER BY last_seen DESC, id DESC OFFSET @MaxRows)
                """, new { MaxRows });
    }

    private const string Columns = "id, directive, blocked, count, first_seen, last_seen, document_path, source_origin";

    public async Task<IReadOnlyList<CspReportDto>> ListAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<Row>($"SELECT {Columns} FROM csp_reports ORDER BY last_seen DESC, id DESC");
        return [.. rows.Select(ToDto)];
    }

    public async Task<CspReportDto?> GetAsync(long id)
    {
        await using var conn = await db.OpenConnectionAsync();
        var row = await conn.QuerySingleOrDefaultAsync<Row>($"SELECT {Columns} FROM csp_reports WHERE id = @id", new { id });
        return row is null ? null : ToDto(row);
    }

    public async Task<bool> DeleteAsync(long id)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteAsync("DELETE FROM csp_reports WHERE id = @id", new { id }) > 0;
    }

    public async Task ClearAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("DELETE FROM csp_reports");
    }
}
