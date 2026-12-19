using System.Security.Claims;
using System.Text.RegularExpressions;
using Bytelog.Api.Data;
using Bytelog.Api.Http;
using Bytelog.Api.Security;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Extensions.Options;
using StackExchange.Redis;

namespace Bytelog.Api.Auth;

public sealed class AuthOptions
{
    public const string Section = "Auth";
    /// <summary>Whether people other than the first user (the admin) may sign up, e.g. to reply.</summary>
    public bool AllowRegistration { get; set; } = true;
}

public sealed record Credentials(string? Username, string? Password);
/// <param name="Name">Display name, or the username.</param>
public sealed record MeDto(string Username, bool IsAdmin, string? Name = null, string? AvatarUrl = null);
public sealed record AuthStateDto(bool SetupRequired, bool RegistrationOpen, MeDto? User);
/// <summary>The password was right; the second step (<c>POST /api/auth/login/2fa</c>) is next.</summary>
public sealed record TwoFactorRequiredDto(bool TwoFactorRequired = true);
public sealed record TwoFactorCodeInput(string? Code);

public static partial class AuthEndpoints
{
    public const int MinPasswordLength = 8;
    public const int MaxPasswordLength = 256;

    public static void MapAuthEndpoints(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/auth").WithTags("Auth");
        g.MapGet("/state", State);
        g.MapGet("/me", Me).RequireAuthorization();
        g.MapPost("/register", Register).RequireRateLimiting("register");
        g.MapPost("/login", Login);
        g.MapPost("/login/2fa", LoginSecondStep);
        g.MapPost("/logout", (Delegate)Logout);
    }

    private static async Task<Ok<AuthStateDto>> State(
        ClaimsPrincipal principal, UserRepository users, Users.ProfileRepository profiles, Settings.SiteSettingsService settings)
    {
        var any = await users.AnyAsync();
        var me = ToMe(principal);
        if (me is not null && principal.Id() is { } id && await profiles.GetAsync(id) is { } p)
        {
            var author = Entries.AuthorDto.Of(p.Username, p.DisplayName, p.AvatarFileId, p.Kind, p.Provider, p.ExternalAvatarUrl);
            me = me with { Name = author.Name, AvatarUrl = author.AvatarUrl };
        }
        return TypedResults.Ok(new AuthStateDto(!any, !any || (await settings.GetSiteAsync()).AllowRegistration, me));
    }

    private static Ok<MeDto> Me(ClaimsPrincipal principal) => TypedResults.Ok(ToMe(principal)!);

    private static async Task<Results<Ok<MeDto>, ValidationProblem, ProblemHttpResult>> Register(
        Credentials body, HttpContext ctx, UserRepository users, IPasswordHasher hasher, Settings.SiteSettingsService settings)
    {
        var username = body.Username?.Trim() ?? "";
        var password = body.Password ?? "";
        var errors = new Dictionary<string, string[]>();
        if (!UsernamePattern().IsMatch(username))
            errors["username"] = ["auth.username_format|3|32"];
        if (password.Length is < MinPasswordLength or > MaxPasswordLength)
            errors["password"] = [$"auth.password_length|{MinPasswordLength}|{MaxPasswordLength}"];
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);

        var result = await users.CreateAsync(username, hasher.Hash(password), (await settings.GetSiteAsync()).AllowRegistration);
        switch (result.Status)
        {
            case CreateUserStatus.RegistrationClosed:
                return TypedResults.Problem("auth.registration_closed", statusCode: StatusCodes.Status403Forbidden);
            case CreateUserStatus.UsernameTaken:
                return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["username"] = ["auth.username_taken"] });
        }

        await SignInAsync(ctx, result.User!);
        return TypedResults.Ok(new MeDto(result.User!.Username, result.User.IsAdmin));
    }

    private static async Task<Results<Ok<MeDto>, Ok<TwoFactorRequiredDto>, ProblemHttpResult>> Login(
        Credentials body, HttpContext ctx, UserRepository users, IPasswordHasher hasher, LoginThrottle throttle,
        LoginEvents events, TwoFactorTickets tickets, ILoggerFactory loggers)
    {
        var log = loggers.CreateLogger("Bytelog.Auth");
        var client = ClientAddress.Key(ctx);

        LoginAttempt attempt;
        try
        {
            attempt = await throttle.BeginAsync(client);
        }
        catch (RedisException ex)
        {
            // Fail closed: without the throttle there is no brute-force protection.
            log.LogError(ex, "Login throttle unavailable");
            return TypedResults.Problem("auth.unavailable", statusCode: StatusCodes.Status503ServiceUnavailable);
        }

        if (attempt.Blocked) return TooManyAttempts(ctx, attempt.RetryAfter);
        if (attempt.Delay > TimeSpan.Zero) await Task.Delay(attempt.Delay, ctx.RequestAborted);

        var username = body.Username?.Trim() ?? "";
        var password = body.Password ?? "";
        var user = username.Length is > 0 and <= 32 && password.Length <= MaxPasswordLength
            ? await users.FindByUsernameAsync(username)
            : null;
        if (user is { Kind: not "local" }) user = null;   // SNS and guest accounts have no password

        PasswordVerification verdict;
        if (user is null)
        {
            hasher.VerifyDummy(password); // same work as a real check: no timing hint that the user is unknown
            verdict = PasswordVerification.Failed;
        }
        else
        {
            verdict = hasher.Verify(password, user.PasswordHash!);
        }

        var meta = RequestMeta.From(ctx);
        if (verdict == PasswordVerification.Failed)
        {
            await events.AddAsync(user?.Id, username, "password", user is null ? "unknown_user" : "wrong_password", meta);
            var nowBlocked = await throttle.FailAsync(client, attempt);
            log.LogWarning("Failed login for {Username} from {Client} (attempt {Attempt}{Blocked})",
                username, client, attempt.Attempt, nowBlocked ? ", now blocked" : "");
            return TypedResults.Problem("auth.wrong_credentials", statusCode: StatusCodes.Status401Unauthorized);
        }

        await throttle.SucceedAsync(client);
        if (verdict == PasswordVerification.SuccessRehashNeeded)
            await users.UpdatePasswordHashAsync(user!.Id, hasher.Hash(password));

        if (user!.Suspended)
        {
            await events.AddAsync(user.Id, user.Username, "password", "suspended", meta);
            return TypedResults.Problem("auth.suspended", statusCode: StatusCodes.Status403Forbidden);
        }
        if (user.TwoFactor)
        {
            tickets.Issue(ctx, user.Id);
            return TypedResults.Ok(new TwoFactorRequiredDto());
        }

        await SignInAsync(ctx, user);
        await events.AddAsync(user.Id, user.Username, "password", "success", meta);
        return TypedResults.Ok(new MeDto(user.Username, user.IsAdmin));
    }

    /// <summary>
    /// Second step of a sign-in with two-step verification: a code from the authenticator app or a
    /// recovery code, within a few minutes of the password step. Throttled per address and per account.
    /// </summary>
    private static async Task<Results<Ok<MeDto>, ProblemHttpResult>> LoginSecondStep(
        TwoFactorCodeInput body, HttpContext ctx, UserRepository users, TwoFactorService twoFactor, TwoFactorTickets tickets,
        LoginThrottle throttle, LoginEvents events, ILoggerFactory loggers)
    {
        var userId = tickets.Read(ctx);
        if (userId is null) return TypedResults.Problem("auth.2fa_expired", statusCode: StatusCodes.Status401Unauthorized);

        var client = ClientAddress.Key(ctx);
        var account = $"2fa:{userId}";
        LoginAttempt byClient, byAccount;
        try
        {
            byClient = await throttle.BeginAsync(client);
            byAccount = await throttle.BeginAsync(account);
        }
        catch (RedisException ex)
        {
            loggers.CreateLogger("Bytelog.Auth").LogError(ex, "Login throttle unavailable");
            return TypedResults.Problem("auth.unavailable", statusCode: StatusCodes.Status503ServiceUnavailable);
        }
        if (byClient.Blocked || byAccount.Blocked)
            return TooManyAttempts(ctx, byClient.RetryAfter > byAccount.RetryAfter ? byClient.RetryAfter : byAccount.RetryAfter);
        var delay = byClient.Delay > byAccount.Delay ? byClient.Delay : byAccount.Delay;
        if (delay > TimeSpan.Zero) await Task.Delay(delay, ctx.RequestAborted);

        var user = await users.FindByIdAsync(userId.Value);
        var meta = RequestMeta.From(ctx);
        if (user is null || !user.TwoFactor)
        {
            tickets.Clear(ctx);
            return TypedResults.Problem("auth.2fa_expired", statusCode: StatusCodes.Status401Unauthorized);
        }
        if (!await twoFactor.CheckAsync(user.Id, body.Code ?? ""))
        {
            await events.AddAsync(user.Id, user.Username, "2fa", "two_factor_failed", meta);
            await throttle.FailAsync(client, byClient);
            await throttle.FailAsync(account, byAccount);
            return TypedResults.Problem("auth.2fa_invalid", statusCode: StatusCodes.Status401Unauthorized);
        }
        await throttle.SucceedAsync(client);
        await throttle.SucceedAsync(account);
        tickets.Clear(ctx);
        if (user.Suspended)
        {
            await events.AddAsync(user.Id, user.Username, "2fa", "suspended", meta);
            return TypedResults.Problem("auth.suspended", statusCode: StatusCodes.Status403Forbidden);
        }

        await SignInAsync(ctx, user);
        await events.AddAsync(user.Id, user.Username, "2fa", "success", meta);
        return TypedResults.Ok(new MeDto(user.Username, user.IsAdmin));
    }

    private static async Task<NoContent> Logout(HttpContext ctx, SessionStore sessions)
    {
        if (ctx.User.Id() is { } userId && SessionStore.CurrentId(ctx.User) is { } sid)
            await sessions.RevokeAsync(userId, sid);
        await ctx.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
        return TypedResults.NoContent();
    }

    private static ProblemHttpResult TooManyAttempts(HttpContext ctx, TimeSpan retryAfter)
    {
        var seconds = (long)Math.Ceiling(retryAfter.TotalSeconds);
        ctx.Response.Headers.RetryAfter = seconds.ToString();
        return TypedResults.Problem(
            $"auth.too_many_attempts|{seconds}",
            statusCode: StatusCodes.Status429TooManyRequests,
            extensions: new Dictionary<string, object?> { ["retryAfterSeconds"] = seconds });
    }

    /// <summary>Starts a server-side session and writes the auth cookie that points at it.</summary>
    internal static async Task SignInAsync(HttpContext ctx, UserRow user)
    {
        var sessions = ctx.RequestServices.GetRequiredService<SessionStore>();
        var sid = await sessions.CreateAsync(user.Id, RequestMeta.From(ctx));
        await ctx.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme,
            SessionStore.Principal(user.Id, user.Username, user.Kind, user.Provider, user.IsAdmin, sid),
            new AuthenticationProperties { IsPersistent = true });
    }

    private static MeDto? ToMe(ClaimsPrincipal p) =>
        p.Identity?.IsAuthenticated == true ? new MeDto(p.Identity.Name ?? "", p.IsAdmin()) : null;

    [GeneratedRegex("^[A-Za-z0-9_]{3,32}$")]
    private static partial Regex UsernamePattern();
}
