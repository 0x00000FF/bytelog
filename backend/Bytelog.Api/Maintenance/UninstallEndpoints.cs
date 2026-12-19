using System.Security.Claims;
using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Bytelog.Api.Http;
using Bytelog.Api.Security;
using Dapper;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Npgsql;
using StackExchange.Redis;

namespace Bytelog.Api.Maintenance;

/// <summary>What removing the install would delete, and what this admin can prove with.</summary>
/// <param name="Available">The admin has a password and a second factor; otherwise the removal cannot start.</param>
public sealed record UninstallInfoDto(
    string SiteName, long Posts, long Comments, long Users, long Files, long FileBytes, long DatabaseBytes, bool SecretKey,
    bool Available, bool Totp, int Passkeys);

/// <param name="Code">An authenticator code or a recovery code.</param>
/// <param name="FlowId">With <paramref name="Credential"/>: a passkey instead of a code.</param>
public sealed record UninstallVerifyInput(
    string? SiteName, string? Password, string? Code, string? FlowId, Fido2NetLib.AuthenticatorAssertionRawResponse? Credential);

public sealed record UninstallTokenDto(string Token, int ExpiresInSeconds);

public sealed record UninstallInput(string? Token, string? SiteName);

/// <summary>
/// Removing the install from the admin: GET what it deletes; POST /verify with the site name, the
/// password and a second factor (code, recovery code or passkey) for a two-minute one-time token; POST
/// with that token and the site name again to delete everything. Attempts are throttled like sign-in.
/// </summary>
public static class UninstallEndpoints
{
    public static void AddUninstall(this IServiceCollection services)
    {
        services.AddSingleton<UninstallTokens>();
        services.AddSingleton<Uninstaller>();
    }

    public static void MapUninstallEndpoints(RouteGroupBuilder admin)
    {
        admin.MapGet("/uninstall", Info);
        admin.MapPost("/uninstall/passkey/options", PasskeyOptions).RequireRateLimiting("reauth");
        admin.MapPost("/uninstall/verify", Verify).RequireRateLimiting("reauth");
        admin.MapPost("/uninstall", Run).RequireRateLimiting("reauth");
    }

    /// <summary>Refuses every other request while the install is being removed.</summary>
    public static IApplicationBuilder UseUninstallGate(this IApplicationBuilder app) => app.Use(async (ctx, next) =>
    {
        if (Uninstaller.Closing && !ctx.Items.ContainsKey(nameof(Uninstaller)))
        {
            ctx.Response.Headers.RetryAfter = "5";
            ctx.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            return;
        }
        await next();
    });

    private static async Task<IResult> Info(ClaimsPrincipal principal, NpgsqlDataSource db, UserRepository users, PasskeyService passkeys,
        Settings.SiteSettingsService settings, IConfiguration config)
    {
        var user = await users.FindByIdAsync(principal.Id()!.Value);
        var keyCount = await passkeys.CountAsync(user!.Id);
        await using var conn = await db.OpenConnectionAsync();
        var c = await conn.QuerySingleAsync<(long Posts, long Comments, long Users, long Files, long FileBytes, long Db)>("""
            SELECT (SELECT count(*) FROM entries WHERE parent_id IS NULL AND deleted_at IS NULL),
                   (SELECT count(*) FROM entries WHERE parent_id IS NOT NULL AND deleted_at IS NULL),
                   (SELECT count(*) FROM users WHERE kind <> 'guest'),
                   (SELECT count(*) FROM files), (SELECT coalesce(sum(size_bytes), 0)::bigint FROM files),
                   pg_database_size(current_database())
            """);
        var verdict = UninstallRules.Check(user.IsAdmin, user is { Kind: "local", PasswordHash: not null }, user.TwoFactor, keyCount);
        return Results.Ok(new UninstallInfoDto((await settings.GetSiteAsync()).Name, c.Posts, c.Comments, c.Users, c.Files, c.FileBytes, c.Db,
            config["Secrets:Key"] is not { Length: > 0 }, verdict == UninstallRules.Verdict.Allowed, user.TwoFactor, keyCount));
    }

    private static async Task<IResult> PasskeyOptions(HttpContext ctx, ClaimsPrincipal principal, PasskeyService passkeys)
    {
        var challenge = await passkeys.BeginSignInAsync(ctx, principal.Id()!.Value);
        return challenge is null ? Results.Problem("passkey.none", statusCode: StatusCodes.Status409Conflict) : Results.Ok(challenge);
    }

    private static async Task<IResult> Verify(
        UninstallVerifyInput input, HttpContext ctx, ClaimsPrincipal principal, UserRepository users, IPasswordHasher hasher,
        TwoFactorService twoFactor, PasskeyService passkeys, LoginThrottle throttle, UninstallTokens tokens,
        Settings.SiteSettingsService settings, ILoggerFactory loggers)
    {
        var user = await users.FindByIdAsync(principal.Id()!.Value);
        var keyCount = await passkeys.CountAsync(user!.Id);
        switch (UninstallRules.Check(user.IsAdmin, user is { Kind: "local", PasswordHash: not null }, user.TwoFactor, keyCount))
        {
            case UninstallRules.Verdict.NoPassword: return Results.Problem("account.no_password", statusCode: StatusCodes.Status403Forbidden);
            case UninstallRules.Verdict.NoSecondFactor: return Results.Problem("uninstall.two_factor_required", statusCode: StatusCodes.Status403Forbidden);
            case UninstallRules.Verdict.NotAdmin: return Results.Forbid();
        }
        var site = (await settings.GetSiteAsync()).Name;
        if (!UninstallRules.SameSiteName(input.SiteName, site))
            return Results.ValidationProblem(new Dictionary<string, string[]> { ["siteName"] = ["uninstall.site_name"] });

        // Throttled like sign-in, by client and by account: password and code guesses count the same.
        var client = ClientAddress.Key(ctx);
        var account = $"uninstall:{user.Id}";
        LoginAttempt byClient, byAccount;
        try
        {
            byClient = await throttle.BeginAsync(client);
            byAccount = await throttle.BeginAsync(account);
        }
        catch (RedisException ex)
        {
            loggers.CreateLogger("Bytelog.Uninstall").LogError(ex, "Throttle unavailable");
            return Results.Problem("auth.unavailable", statusCode: StatusCodes.Status503ServiceUnavailable);
        }
        if (byClient.Blocked || byAccount.Blocked)
        {
            var wait = (long)Math.Ceiling((byClient.RetryAfter > byAccount.RetryAfter ? byClient.RetryAfter : byAccount.RetryAfter).TotalSeconds);
            ctx.Response.Headers.RetryAfter = wait.ToString();
            return Results.Problem($"auth.too_many_attempts|{wait}", statusCode: StatusCodes.Status429TooManyRequests,
                extensions: new Dictionary<string, object?> { ["retryAfterSeconds"] = wait });
        }
        var delay = byClient.Delay > byAccount.Delay ? byClient.Delay : byAccount.Delay;
        if (delay > TimeSpan.Zero) await Task.Delay(delay, ctx.RequestAborted);

        async Task<IResult> Fail(string field, string code)
        {
            await throttle.FailAsync(client, byClient);
            await throttle.FailAsync(account, byAccount);
            return Results.ValidationProblem(new Dictionary<string, string[]> { [field] = [code] });
        }

        var pw = input.Password ?? "";
        if (pw.Length > AuthEndpoints.MaxPasswordLength || hasher.Verify(pw, user.PasswordHash!) == PasswordVerification.Failed)
            return await Fail("password", "auth.wrong_password");
        var second = input.FlowId is not null && input.Credential is not null
            ? keyCount > 0 && await passkeys.FinishSignInAsync(ctx, input.FlowId, input.Credential, user.Id) == user.Id
            : user.TwoFactor && !string.IsNullOrWhiteSpace(input.Code) && await twoFactor.CheckAsync(user.Id, input.Code.Trim());
        if (!second) return await Fail("code", "auth.2fa_invalid");
        await throttle.SucceedAsync(client);
        await throttle.SucceedAsync(account);
        return Results.Ok(new UninstallTokenDto(tokens.Issue(user.Id, site), (int)UninstallTokens.Lifetime.TotalSeconds));
    }

    private static async Task<IResult> Run(
        UninstallInput input, HttpContext ctx, ClaimsPrincipal principal, UninstallTokens tokens, Uninstaller uninstaller,
        Settings.SiteSettingsService settings, IConnectionMultiplexer redis, IConfiguration config, IWebHostEnvironment env,
        IEnumerable<IHostedService> hosted, Microsoft.Extensions.Options.IOptions<HostOptions> hostOptions, IHostApplicationLifetime life,
        ILoggerFactory loggers)
    {
        var userId = principal.Id()!.Value;
        if (!tokens.Take(input.Token, userId, input.SiteName))
            return Results.Problem("uninstall.token_invalid", statusCode: StatusCodes.Status403Forbidden);
        if (!UninstallRules.SameSiteName(input.SiteName, (await settings.GetSiteAsync()).Name))
            return Results.ValidationProblem(new Dictionary<string, string[]> { ["siteName"] = ["uninstall.site_name"] });

        var log = loggers.CreateLogger("Bytelog.Uninstall");
        var who = principal.Identity?.Name ?? userId.ToString();
        var ip = RequestMeta.From(ctx).Ip;
        log.LogWarning("Removing the install: requested by {User} (id {UserId}) from {Ip} at {At:O}", who, userId, ip, DateTimeOffset.UtcNow);

        // 1. no more requests but this one; 2. background work stops.
        ctx.Items[nameof(Uninstaller)] = true;
        Uninstaller.Closing = true;
        try
        {
            // Stopped here rather than by the host, which would take their cancellation for a failure and stop.
            hostOptions.Value.BackgroundServiceExceptionBehavior = BackgroundServiceExceptionBehavior.Ignore;
            foreach (var service in hosted.Where(h => h.GetType().Assembly == typeof(UninstallEndpoints).Assembly))
            {
                using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(10));
                try { await service.StopAsync(stop.Token); }
                catch (Exception e) when (e is OperationCanceledException or InvalidOperationException) { }
            }
            // 3–5. database, Redis, storage (the secret key last).
            var plan = UninstallPlan.From(config, env, new Setup.InstallProbe(config, env).ConnectionString()
                ?? throw new InvalidOperationException("No database configured."));
            var redisDb = ConfigurationOptions.Parse(config.GetConnectionString("Redis") ?? "").DefaultDatabase ?? 0;
            await uninstaller.RunAsync(plan, redis, redisDb, who, ip, CancellationToken.None);
        }
        catch (Exception e)
        {
            log.LogError(e, "Removing the install stopped part way; run it again to finish");
            Uninstaller.Closing = false;
            return Results.Problem("uninstall.failed", statusCode: StatusCodes.Status500InternalServerError);
        }

        // 6–7. the cookie goes, and once this answer is out the process drops every cache and starts the setup wizard.
        await ctx.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
        Uninstaller.BackToSetup = true;
        ctx.Response.OnCompleted(() => { life.StopApplication(); return Task.CompletedTask; });
        return Results.Ok(new { removed = true });
    }
}
