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
        g.MapPost("/logout", (Delegate)Logout);
    }

    private static async Task<Ok<AuthStateDto>> State(
        ClaimsPrincipal principal, UserRepository users, Users.ProfileRepository profiles, IOptions<AuthOptions> opt)
    {
        var any = await users.AnyAsync();
        var me = ToMe(principal);
        if (me is not null && principal.Id() is { } id && await profiles.GetAsync(id) is { } p)
        {
            var author = Entries.AuthorDto.Of(p.Username, p.DisplayName, p.AvatarFileId, p.Kind, p.Provider, p.ExternalAvatarUrl);
            me = me with { Name = author.Name, AvatarUrl = author.AvatarUrl };
        }
        return TypedResults.Ok(new AuthStateDto(!any, !any || opt.Value.AllowRegistration, me));
    }

    private static Ok<MeDto> Me(ClaimsPrincipal principal) => TypedResults.Ok(ToMe(principal)!);

    private static async Task<Results<Ok<MeDto>, ValidationProblem, ProblemHttpResult>> Register(
        Credentials body, HttpContext ctx, UserRepository users, IPasswordHasher hasher, IOptions<AuthOptions> opt)
    {
        var username = body.Username?.Trim() ?? "";
        var password = body.Password ?? "";
        var errors = new Dictionary<string, string[]>();
        if (!UsernamePattern().IsMatch(username))
            errors["username"] = ["3-32 characters: letters, digits or '_'."];
        if (password.Length is < MinPasswordLength or > MaxPasswordLength)
            errors["password"] = [$"Password must be {MinPasswordLength}-{MaxPasswordLength} characters."];
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);

        var result = await users.CreateAsync(username, hasher.Hash(password), opt.Value.AllowRegistration);
        switch (result.Status)
        {
            case CreateUserStatus.RegistrationClosed:
                return TypedResults.Problem("Registration is closed.", statusCode: StatusCodes.Status403Forbidden);
            case CreateUserStatus.UsernameTaken:
                return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["username"] = ["That username is taken."] });
        }

        await SignInAsync(ctx, result.User!);
        return TypedResults.Ok(new MeDto(result.User!.Username, result.User.IsAdmin));
    }

    private static async Task<Results<Ok<MeDto>, ProblemHttpResult>> Login(
        Credentials body, HttpContext ctx, UserRepository users, IPasswordHasher hasher, LoginThrottle throttle,
        ILoggerFactory loggers)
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
            return TypedResults.Problem("Login is temporarily unavailable.", statusCode: StatusCodes.Status503ServiceUnavailable);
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

        if (verdict == PasswordVerification.Failed)
        {
            var nowBlocked = await throttle.FailAsync(client, attempt);
            log.LogWarning("Failed login for {Username} from {Client} (attempt {Attempt}{Blocked})",
                username, client, attempt.Attempt, nowBlocked ? ", now blocked" : "");
            return TypedResults.Problem("Wrong username or password.", statusCode: StatusCodes.Status401Unauthorized);
        }

        await throttle.SucceedAsync(client);
        if (verdict == PasswordVerification.SuccessRehashNeeded)
            await users.UpdatePasswordHashAsync(user!.Id, hasher.Hash(password));

        await SignInAsync(ctx, user!);
        return TypedResults.Ok(new MeDto(user!.Username, user.IsAdmin));
    }

    private static async Task<NoContent> Logout(HttpContext ctx)
    {
        await ctx.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
        return TypedResults.NoContent();
    }

    private static ProblemHttpResult TooManyAttempts(HttpContext ctx, TimeSpan retryAfter)
    {
        var seconds = (long)Math.Ceiling(retryAfter.TotalSeconds);
        ctx.Response.Headers.RetryAfter = seconds.ToString();
        return TypedResults.Problem(
            $"Too many failed logins. Try again in {Math.Ceiling(seconds / 60.0)} minutes.",
            statusCode: StatusCodes.Status429TooManyRequests,
            extensions: new Dictionary<string, object?> { ["retryAfterSeconds"] = seconds });
    }

    internal static Task SignInAsync(HttpContext ctx, UserRow user)
    {
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, user.Id.ToString()),
            new(ClaimTypes.Name, user.Username),
            new(CurrentUser.KindClaim, user.Kind),
        };
        if (user.Provider is not null) claims.Add(new Claim(CurrentUser.ProviderClaim, user.Provider));
        if (user.IsAdmin) claims.Add(new Claim(ClaimTypes.Role, CurrentUser.AdminRole));
        var identity = new ClaimsIdentity(claims, CookieAuthenticationDefaults.AuthenticationScheme);
        return ctx.SignInAsync(CookieAuthenticationDefaults.AuthenticationScheme, new ClaimsPrincipal(identity),
            new AuthenticationProperties { IsPersistent = true });
    }

    private static MeDto? ToMe(ClaimsPrincipal p) =>
        p.Identity?.IsAuthenticated == true ? new MeDto(p.Identity.Name ?? "", p.IsAdmin()) : null;

    [GeneratedRegex("^[A-Za-z0-9_]{3,32}$")]
    private static partial Regex UsernamePattern();
}
