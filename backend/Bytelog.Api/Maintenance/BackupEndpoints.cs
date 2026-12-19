using System.Collections.Concurrent;
using System.Security.Claims;
using System.Security.Cryptography;
using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Bytelog.Api.Security;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Maintenance;

/// <param name="Password">The admin's own password, asked again.</param>
/// <param name="BackupPassword">Keys the backup: its HMAC always, its encryption when <paramref name="Encrypt"/>.</param>
/// <param name="Thumbnails">Keep post thumbnails in it (otherwise the restored site makes them again).</param>
public sealed record BackupInput(string? Password, string? BackupPassword, bool Encrypt = true, bool Thumbnails = true);

/// <summary>A backup ready to download once, at <c>/api/admin/backups/{Ticket}</c>.</summary>
public sealed record BackupTicketDto(string Ticket, string FileName, long EstimatedBytes);

/// <param name="State">"ready" (not started), "running", "done" or "failed".</param>
public sealed record BackupProgressDto(string State, long Bytes, long EstimatedBytes);

public sealed record BackupEstimateDto(long EstimatedBytes);

/// <summary>
/// Backups for the admin. A POST (with the admin's password again) derives the keys and returns a
/// one-time ticket; the browser then downloads <c>GET /api/admin/backups/{ticket}</c>, which is written
/// straight into the response while the page polls its progress. Each download is recorded.
/// </summary>
public sealed class BackupJobs(TimeProvider clock)
{
    public static readonly TimeSpan StartWithin = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan KeepFinished = TimeSpan.FromMinutes(10);
    private readonly ConcurrentDictionary<string, Job> _jobs = new();
    private readonly SemaphoreSlim _running = new(1, 1);

    public sealed class Job(long userId, BackupKeys keys, bool encrypt, bool thumbnails, long estimate, DateTimeOffset created, string fileName)
    {
        public long UserId { get; } = userId;
        public BackupKeys Keys { get; } = keys;
        public bool Encrypt { get; } = encrypt;
        public bool Thumbnails { get; } = thumbnails;
        public long Estimate { get; } = estimate;
        public DateTimeOffset Created { get; } = created;
        public string FileName { get; } = fileName;
        public string State { get; set; } = "ready";
        public long Bytes;
        public DateTimeOffset? Finished { get; set; }
    }

    public string Add(Job job)
    {
        Sweep();
        var ticket = Convert.ToBase64String(RandomNumberGenerator.GetBytes(24)).Replace('+', '-').Replace('/', '_');
        _jobs[ticket] = job;
        return ticket;
    }

    /// <summary>The job behind a ticket, for its owner only; null when unknown, expired or someone else's.</summary>
    public Job? Find(string ticket, long userId)
    {
        Sweep();
        return _jobs.TryGetValue(ticket, out var j) && j.UserId == userId ? j : null;
    }

    /// <summary>Takes a ready job for downloading: once, within <see cref="StartWithin"/>, one backup at a time.</summary>
    public async Task<Job?> StartAsync(string ticket, long userId)
    {
        var job = Find(ticket, userId);
        if (job is null) return null;
        lock (job)
        {
            if (job.State != "ready" || clock.GetUtcNow() - job.Created > StartWithin) return null;
            job.State = "running";
        }
        if (!await _running.WaitAsync(0))
        {
            job.State = "failed";
            return null;
        }
        return job;
    }

    public void Finish(Job job, bool ok)
    {
        job.State = ok ? "done" : "failed";
        job.Finished = clock.GetUtcNow();
        CryptographicOperations.ZeroMemory(job.Keys.EncryptionKey);
        CryptographicOperations.ZeroMemory(job.Keys.MacKey);
        _running.Release();
    }

    private void Sweep()
    {
        var now = clock.GetUtcNow();
        foreach (var (k, j) in _jobs)
            if ((j.State == "ready" && now - j.Created > StartWithin) || (j.Finished is { } f && now - f > KeepFinished))
                _jobs.TryRemove(k, out _);
    }
}

public static class BackupEndpoints
{
    public static void AddBackups(this IServiceCollection services)
    {
        services.AddSingleton<BackupJobs>();
        services.AddSingleton<BackupWriter>();
        services.AddSingleton<Admin.AdminEvents>();
    }

    public static void MapBackupEndpoints(RouteGroupBuilder admin)
    {
        admin.MapGet("/backups/estimate", async (bool? thumbnails, BackupWriter writer, CancellationToken ct) =>
            TypedResults.Ok(new BackupEstimateDto(await writer.EstimateAsync(thumbnails ?? true, ct))));
        admin.MapPost("/backups", Create).RequireRateLimiting("reauth");
        admin.MapGet("/backups/{ticket}/progress", (string ticket, ClaimsPrincipal user, BackupJobs jobs) =>
            jobs.Find(ticket, user.Id()!.Value) is { } j
                ? Results.Ok(new BackupProgressDto(j.State, Interlocked.Read(ref j.Bytes), j.Estimate))
                : Results.NotFound());
        admin.MapGet("/backups/{ticket}", Download);
        admin.MapGet("/events", async (int? limit, Admin.AdminEvents events) =>
            TypedResults.Ok(await events.ListAsync(Math.Clamp(limit ?? 20, 1, 100))));
    }

    private static async Task<IResult> Create(
        BackupInput input, ClaimsPrincipal principal, UserRepository users, IPasswordHasher hasher, BackupWriter writer, BackupJobs jobs,
        Settings.SiteSettingsService settings, TimeProvider clock, CancellationToken ct)
    {
        var user = await users.FindByIdAsync(principal.Id()!.Value);
        if (user is not { Kind: "local", PasswordHash: not null })
            return TypedResults.Problem("account.no_password", statusCode: StatusCodes.Status409Conflict);
        var pw = input.Password ?? "";
        if (pw.Length > AuthEndpoints.MaxPasswordLength || hasher.Verify(pw, user.PasswordHash) == PasswordVerification.Failed)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["password"] = ["auth.wrong_password"] });
        var backupPassword = input.BackupPassword ?? "";
        if (backupPassword.Length is < BackupFormat.MinPasswordLength or > BackupFormat.MaxPasswordLength)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                ["backupPassword"] = [$"backup.password_length|{BackupFormat.MinPasswordLength}|{BackupFormat.MaxPasswordLength}"],
            });

        var keys = BackupFormat.NewKeys(backupPassword);
        var now = clock.GetUtcNow();
        var site = (await settings.GetSiteAsync()).Name;
        var fileName = $"{FileNamePart(site)}-{now.ToOffset(TimeSpan.FromHours(9)):yyyyMMdd-HHmm}{BackupFormat.FileExtension}";
        var estimate = await writer.EstimateAsync(input.Thumbnails, ct);
        var ticket = jobs.Add(new BackupJobs.Job(user.Id, keys, input.Encrypt, input.Thumbnails, estimate, now, fileName));
        return TypedResults.Ok(new BackupTicketDto(ticket, fileName, estimate));
    }

    private static async Task Download(
        string ticket, HttpContext ctx, ClaimsPrincipal principal, BackupJobs jobs, BackupWriter writer, Admin.AdminEvents events,
        ILoggerFactory loggers)
    {
        var userId = principal.Id()!.Value;
        var job = await jobs.StartAsync(ticket, userId);
        if (job is null)
        {
            await Results.NotFound().ExecuteAsync(ctx);
            return;
        }
        var log = loggers.CreateLogger("Bytelog.Backup");
        var ok = false;
        try
        {
            ctx.Features.Get<IHttpResponseBodyFeature>()?.DisableBuffering();
            var r = ctx.Response;
            r.ContentType = "application/octet-stream";
            r.Headers.ContentDisposition = new Microsoft.Net.Http.Headers.ContentDispositionHeaderValue("attachment")
            {
                FileNameStar = job.FileName,
                FileName = "bytelog" + BackupFormat.FileExtension,
            }.ToString();
            r.Headers.CacheControl = "no-store";
            await writer.WriteAsync(r.Body, job.Keys, job.Encrypt, job.Thumbnails, n => Interlocked.Exchange(ref job.Bytes, n), ctx.RequestAborted);
            ok = true;
        }
        catch (Exception e) when (e is OperationCanceledException or IOException)
        {
            log.LogWarning("Backup download stopped after {Bytes} bytes", Interlocked.Read(ref job.Bytes));
        }
        catch (Exception e)
        {
            log.LogError(e, "Backup failed after {Bytes} bytes", Interlocked.Read(ref job.Bytes));
            if (!ctx.Response.HasStarted) ctx.Response.StatusCode = StatusCodes.Status500InternalServerError;
        }
        finally
        {
            jobs.Finish(job, ok);
            await events.AddAsync(Admin.AdminEvents.Backup, userId, Http.RequestMeta.From(ctx), new
            {
                completed = ok, bytes = Interlocked.Read(ref job.Bytes), encrypted = job.Encrypt, thumbnails = job.Thumbnails, fileName = job.FileName,
            });
        }
    }

    /// <summary>A file-name-safe form of the site name (letters and digits of any script, '-').</summary>
    internal static string FileNamePart(string site)
    {
        var chars = site.Normalize(System.Text.NormalizationForm.FormC)
            .Select(c => char.IsLetterOrDigit(c) ? c : '-').ToArray();
        var s = string.Join('-', new string(chars).Split('-', StringSplitOptions.RemoveEmptyEntries));
        return s.Length == 0 ? "bytelog" : s.Length > 40 ? s[..40] : s;
    }
}
