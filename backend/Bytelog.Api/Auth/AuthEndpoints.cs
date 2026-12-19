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
    /// <summary>Whether people may sign up (e.g. to reply); the admin is made by the setup wizard.</summary>
    public bool AllowRegistration { get; set; } = true;
}

/// <param name="Client">Browser fingerprint signals, recorded with the sign-in.</param>
public sealed record Credentials(string? Username, string? Password, string? Email = null, System.Text.Json.JsonElement? Client = null);
/// <param name="Name">Display name, or the username.</param>
/// <param name="MustVerifyEmail">The site requires a confirmed email address to post or comment, and this account has none yet.</param>
public sealed record MeDto(string Username, bool IsAdmin, string? Name = null, string? AvatarUrl = null, bool MustVerifyEmail = false);
public sealed record AuthStateDto(bool RegistrationOpen, MeDto? User);
/// <summary>The password was right; the second step (<c>POST /api/auth/login/2fa</c>) is next.</summary>
/// <param name="Passkey">The account has passkeys, so the second step may use one instead of a code.</param>
public sealed record TwoFactorRequiredDto(bool Passkey, bool TwoFactorRequired = true);
public sealed record PasskeySignInInput(string? FlowId, Fido2NetLib.AuthenticatorAssertionRawResponse? Credential, System.Text.Json.JsonElement? Client = null);
public sealed record TwoFactorCodeInput(string? Code, System.Text.Json.JsonElement? Client = null);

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
        g.MapPost("/passkey/options", async (HttpContext ctx, PasskeyService passkeys) => TypedResults.Ok(await passkeys.BeginSignInAsync(ctx, null)));
        g.MapPost("/passkey", PasskeySignIn);
        g.MapPost("/login/2fa/passkey/options", SecondStepPasskeyOptions);
        g.MapPost("/login/2fa/passkey", SecondStepPasskey);
        g.MapPost("/logout", (Delegate)Logout);
    }

    private static async Task<Ok<AuthStateDto>> State(
        ClaimsPrincipal principal, UserRepository users, Users.ProfileRepository profiles, Settings.SiteSettingsService settings,
        Mail.EmailVerification verification)
    {
        var me = ToMe(principal);
        if (me is not null && principal.Id() is { } id && await profiles.GetAsync(id) is { } p)
        {
            var author = Entries.AuthorDto.Of(p.Username, p.DisplayName, p.AvatarFileId, p.Kind, p.Provider, p.ExternalAvatarUrl);
            me = me with { Name = author.Name, AvatarUrl = author.AvatarUrl, MustVerifyEmail = !await verification.MayWriteAsync(id, me.IsAdmin) };
        }
        return TypedResults.Ok(new AuthStateDto((await settings.GetSiteAsync()).AllowRegistration, me));
    }

    private static Ok<MeDto> Me(ClaimsPrincipal principal) => TypedResults.Ok(ToMe(principal)!);

    private static async Task<Results<Ok<MeDto>, ValidationProblem, ProblemHttpResult>> Register(
        Credentials body, HttpContext ctx, UserRepository users, IPasswordHasher hasher, Settings.SiteSettingsService settings,
        Mail.EmailVerification verification)
    {
        var site = await settings.GetSiteAsync();
        var email = string.IsNullOrWhiteSpace(body.Email) ? null : body.Email.Trim();
        var username = body.Username?.Trim() ?? "";
        var password = body.Password ?? "";
        var errors = new Dictionary<string, string[]>();
        if (!UsernamePattern().IsMatch(username))
            errors["username"] = ["auth.username_format|3|32"];
        if (password.Length is < MinPasswordLength or > MaxPasswordLength)
            errors["password"] = [$"auth.password_length|{MinPasswordLength}|{MaxPasswordLength}"];
        if (email is null ? site.RequireEmailVerification : !Mail.EmailVerification.IsValidAddress(email))
            errors["email"] = [email is null ? "email.required" : "email.invalid"];
        else if (email is not null && await verification.IsTakenAsync(email))
            errors["email"] = ["email.taken"];
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);

        var result = await users.CreateAsync(username, hasher.Hash(password), site.AllowRegistration);
        switch (result.Status)
        {
            case CreateUserStatus.RegistrationClosed:
                return TypedResults.Problem("auth.registration_closed", statusCode: StatusCodes.Status403Forbidden);
            case CreateUserStatus.UsernameTaken:
                return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["username"] = ["auth.username_taken"] });
        }

        await SignInAsync(ctx, result.User!);
        // The account exists either way; a mail that can't go out now can be resent from the account page.
        if (email is not null) await verification.RequestAsync(ctx, result.User!.Id, email);
        return TypedResults.Ok(new MeDto(result.User!.Username, result.User.IsAdmin,
            MustVerifyEmail: !await verification.MayWriteAsync(result.User.Id, result.User.IsAdmin)));
    }

    private static async Task<Results<Ok<MeDto>, Ok<TwoFactorRequiredDto>, ProblemHttpResult>> Login(
        Credentials body, HttpContext ctx, UserRepository users, IPasswordHasher hasher, LoginThrottle throttle,
        LoginEvents events, TwoFactorTickets tickets, PasskeyService passkeys, ILoggerFactory loggers)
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
            await events.AddAsync(user?.Id, username, "password", user is null ? "unknown_user" : "wrong_password", meta, body.Client);
            var nowBlocked = await throttle.FailAsync(client, attempt, LoginThrottle.PasswordSubject(username));
            log.LogWarning("Failed login for {Username} from {Client} (attempt {Attempt}{Blocked})",
                username, client, attempt.Attempt, nowBlocked ? ", now blocked" : "");
            return TypedResults.Problem("auth.wrong_credentials", statusCode: StatusCodes.Status401Unauthorized);
        }

        await throttle.SucceedAsync(client, LoginThrottle.PasswordSubject(username));
        if (verdict == PasswordVerification.SuccessRehashNeeded)
            await users.UpdatePasswordHashAsync(user!.Id, hasher.Hash(password));

        if (user!.Suspended)
        {
            await events.AddAsync(user.Id, user.Username, "password", "suspended", meta, body.Client);
            return TypedResults.Problem("auth.suspended", statusCode: StatusCodes.Status403Forbidden);
        }
        if (user.TwoFactor)
        {
            tickets.Issue(ctx, user.Id);
            return TypedResults.Ok(new TwoFactorRequiredDto(await passkeys.CountAsync(user.Id) > 0));
        }

        var sid = await SignInAsync(ctx, user);
        await events.AddAsync(user.Id, user.Username, "password", "success", meta, body.Client, sid);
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
            await events.AddAsync(user.Id, user.Username, "2fa", "two_factor_failed", meta, body.Client);
            await throttle.FailAsync(client, byClient, account);
            await throttle.FailAsync(account, byAccount);
            return TypedResults.Problem("auth.2fa_invalid", statusCode: StatusCodes.Status401Unauthorized);
        }
        await throttle.SucceedAsync(client, account);
        await throttle.ClearAsync(account);
        tickets.Clear(ctx);
        if (user.Suspended)
        {
            await events.AddAsync(user.Id, user.Username, "2fa", "suspended", meta, body.Client);
            return TypedResults.Problem("auth.suspended", statusCode: StatusCodes.Status403Forbidden);
        }

        var sid = await SignInAsync(ctx, user);
        await events.AddAsync(user.Id, user.Username, "2fa", "success", meta, body.Client, sid);
        return TypedResults.Ok(new MeDto(user.Username, user.IsAdmin));
    }

    /// <summary>Sign-in with a passkey alone (user verification required): no password, no second step.</summary>
    private static async Task<IResult> PasskeySignIn(
        PasskeySignInInput body, HttpContext ctx, UserRepository users, PasskeyService passkeys, LoginThrottle throttle,
        LoginEvents events, ILoggerFactory loggers)
    {
        var client = ClientAddress.Key(ctx);
        LoginAttempt attempt;
        try { attempt = await throttle.BeginAsync(client); }
        catch (RedisException ex)
        {
            loggers.CreateLogger("Bytelog.Auth").LogError(ex, "Login throttle unavailable");
            return TypedResults.Problem("auth.unavailable", statusCode: StatusCodes.Status503ServiceUnavailable);
        }
        if (attempt.Blocked) return TooManyAttempts(ctx, attempt.RetryAfter);

        var userId = body.FlowId is null || body.Credential is null ? null : await passkeys.FinishSignInAsync(ctx, body.FlowId, body.Credential, null);
        var user = userId is { } id ? await users.FindByIdAsync(id) : null;
        if (user is null)
        {
            await throttle.FailAsync(client, attempt);
            return TypedResults.Problem("passkey.failed", statusCode: StatusCodes.Status401Unauthorized);
        }
        await throttle.SucceedAsync(client);
        var meta = RequestMeta.From(ctx);
        if (user.Suspended)
        {
            await events.AddAsync(user.Id, user.Username, "passkey", "suspended", meta, body.Client);
            return TypedResults.Problem("auth.suspended", statusCode: StatusCodes.Status403Forbidden);
        }
        var sid = await SignInAsync(ctx, user);
        await events.AddAsync(user.Id, user.Username, "passkey", "success", meta, body.Client, sid);
        return TypedResults.Ok(new MeDto(user.Username, user.IsAdmin));
    }

    private static async Task<IResult> SecondStepPasskeyOptions(HttpContext ctx, TwoFactorTickets tickets, PasskeyService passkeys)
    {
        if (tickets.Read(ctx) is not { } userId) return TypedResults.Problem("auth.2fa_expired", statusCode: StatusCodes.Status401Unauthorized);
        var challenge = await passkeys.BeginSignInAsync(ctx, userId);
        return challenge is null ? TypedResults.Problem("passkey.none", statusCode: StatusCodes.Status409Conflict) : TypedResults.Ok(challenge);
    }

    /// <summary>The second step answered with one of the user's passkeys instead of a code.</summary>
    private static async Task<IResult> SecondStepPasskey(
        PasskeySignInInput body, HttpContext ctx, UserRepository users, PasskeyService passkeys, TwoFactorTickets tickets,
        LoginThrottle throttle, LoginEvents events)
    {
        if (tickets.Read(ctx) is not { } userId) return TypedResults.Problem("auth.2fa_expired", statusCode: StatusCodes.Status401Unauthorized);
        var account = $"2fa:{userId}";
        var attempt = await throttle.BeginAsync(account);
        if (attempt.Blocked) return TooManyAttempts(ctx, attempt.RetryAfter);
        var user = await users.FindByIdAsync(userId);
        var meta = RequestMeta.From(ctx);
        var ok = user is not null && body.FlowId is not null && body.Credential is not null
                 && await passkeys.FinishSignInAsync(ctx, body.FlowId, body.Credential, userId) == userId;
        if (!ok)
        {
            await events.AddAsync(userId, user?.Username, "passkey", "two_factor_failed", meta, body.Client);
            await throttle.FailAsync(account, attempt);
            return TypedResults.Problem("passkey.failed", statusCode: StatusCodes.Status401Unauthorized);
        }
        await throttle.ClearAsync(account);
        tickets.Clear(ctx);
        if (user!.Suspended)
        {
            await events.AddAsync(user.Id, user.Username, "passkey", "suspended", meta, body.Client);
            return TypedResults.Problem("auth.suspended", statusCode: StatusCodes.Status403Forbidden);
        }
        var sid = await SignInAsync(ctx, user);
        await events.AddAsync(user.Id, user.Username, "passkey", "success", meta, body.Client, sid);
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
    internal static async Task<Guid> SignInAsync(HttpContext ctx, UserRow user)
    {
        var sessions = ctx.RequestServices.GetRequiredService<SessionStore>();
        var sid = await sessions.CreateAsync(user.Id, RequestMeta.From(ctx));
        await ctx.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme,
            SessionStore.Principal(user.Id, user.Username, user.Kind, user.Provider, user.IsAdmin, sid),
            new AuthenticationProperties { IsPersistent = true });
        return sid;
    }

    private static MeDto? ToMe(ClaimsPrincipal p) =>
        p.Identity?.IsAuthenticated == true ? new MeDto(p.Identity.Name ?? "", p.IsAdmin()) : null;

    internal static bool IsValidUsername(string username) => UsernamePattern().IsMatch(username);

    [GeneratedRegex("^[A-Za-z0-9_]{3,32}$")]
    private static partial Regex UsernamePattern();
}
