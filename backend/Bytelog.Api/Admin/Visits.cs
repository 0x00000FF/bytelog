using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Bytelog.Api.Auth;
using Bytelog.Api.Http;
using Dapper;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Bytelog.Api.Admin;

public sealed class VisitOptions
{
    public const string Section = "Visits";
    public int RetentionDays { get; set; } = 90;
    /// <summary>Secret for visitor hashes; set it so unique-visitor counts survive restarts.</summary>
    public string? HashKey { get; set; }
}

public sealed record VisitInput(string? Path, string? Referrer);

/// <summary>Collects page views reported by the browser.</summary>
public static partial class VisitEndpoints
{
    public static void MapVisitEndpoints(this IEndpointRouteBuilder app) =>
        app.MapPost("/api/visits", Record).WithTags("Visits").RequireRateLimiting("visits");

    private static async Task<NoContent> Record(
        VisitInput input, HttpContext ctx, ClaimsPrincipal user, NpgsqlDataSource db, VisitHasher hasher)
    {
        var path = input.Path?.Trim() ?? "";
        if (!path.StartsWith('/') || path.Length > 500 || path.StartsWith("/admin")) return TypedResults.NoContent();

        var meta = RequestMeta.From(ctx);
        string? referrer = null, referrerHost = null;
        if (Uri.TryCreate(input.Referrer, UriKind.Absolute, out var r) && r.Scheme is "http" or "https")
        {
            referrer = r.AbsoluteUri.Length > 1000 ? r.AbsoluteUri[..1000] : r.AbsoluteUri;
            referrerHost = r.Host;
        }
        var publicId = EntryPath().Match(path) is { Success: true } m ? m.Groups[1].Value : null;

        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO visits (path, entry_id, referrer, referrer_host, client_ip, user_agent, accept_language,
                                client_hints, user_id, visitor_hash, is_bot)
            VALUES (@path, (SELECT id FROM entries WHERE public_id = @publicId), @referrer, @referrerHost, @ip::inet,
                    @ua, @lang, @hints::jsonb, @userId, @hash, @isBot)
            """, new
        {
            path, publicId, referrer, referrerHost, ip = meta.Ip, ua = meta.UserAgent, lang = meta.AcceptLanguage,
            hints = meta.ClientHintsJson, userId = user.Id(), hash = hasher.Hash(meta.Ip, meta.UserAgent),
            isBot = IsBot(meta.UserAgent),
        });
        return TypedResults.NoContent();
    }

    public static bool IsBot(string? ua) => ua is null || BotPattern().IsMatch(ua);

    [GeneratedRegex(@"^/e/([A-Za-z0-9]{12})(?:[/?#]|$)")]
    private static partial Regex EntryPath();

    [GeneratedRegex(@"bot|crawl|spider|slurp|preview|headless|python-requests|curl|wget|httpclient", RegexOptions.IgnoreCase)]
    private static partial Regex BotPattern();
}

/// <summary>HMAC(key, utc date | ip | user agent): the same visitor on the same day hashes the same.</summary>
public sealed class VisitHasher
{
    private readonly byte[] _key;

    public VisitHasher(IOptions<VisitOptions> options, ILogger<VisitHasher> log)
    {
        if (string.IsNullOrEmpty(options.Value.HashKey))
        {
            log.LogWarning("Visits:HashKey is not set; unique visitor counts reset on restart.");
            _key = RandomNumberGenerator.GetBytes(32);
        }
        else _key = Encoding.UTF8.GetBytes(options.Value.HashKey);
    }

    public byte[] Hash(string? ip, string? userAgent) =>
        HMACSHA256.HashData(_key, Encoding.UTF8.GetBytes($"{DateTime.UtcNow:yyyy-MM-dd}|{ip}|{userAgent}"));
}

/// <summary>Deletes visits past the retention period, hourly.</summary>
/// <summary>Hourly: drops visits and sign-in events past the retention the admin set, and dead sessions.</summary>
public sealed class VisitRetentionService(NpgsqlDataSource db, Settings.SiteSettingsService settings, ILogger<VisitRetentionService> log)
    : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromHours(1));
        do
        {
            try
            {
                await using var conn = await db.OpenConnectionAsync(stop);
                var days = (await settings.GetSiteAsync()).VisitRetentionDays;
                var n = await conn.ExecuteAsync("DELETE FROM visits WHERE at < now() - make_interval(days => @days)", new { days });
                if (n > 0) log.LogInformation("Deleted {Count} visits past retention", n);
                n = await conn.ExecuteAsync("DELETE FROM login_events WHERE at < now() - make_interval(days => @days)", new { days });
                if (n > 0) log.LogInformation("Deleted {Count} sign-in events past retention", n);
                // The auth cookie lives 14 days (sliding): a session unseen for 30 days is gone either way.
                await conn.ExecuteAsync("""
                    DELETE FROM user_sessions
                    WHERE revoked_at < now() - interval '30 days' OR last_seen_at < now() - interval '30 days'
                    """);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                log.LogWarning(ex, "Visit retention run failed");
            }
        } while (await timer.WaitForNextTickAsync(stop));
    }
}
