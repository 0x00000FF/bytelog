using System.Security.Claims;
using Bytelog.Api.Data;
using Bytelog.Api.Security;
using StackExchange.Redis;

namespace Bytelog.Api.Auth;

/// <summary>
/// The signed-in user's current password, asked again before something sensitive (two-step
/// verification, passkeys, linking, the email address, backups, another account's role or password).
/// Guesses are throttled per account like a sign-in: a borrowed session cannot be used to find the
/// password by trying.
/// </summary>
public sealed class Reauth(UserRepository users, IPasswordHasher hasher, LoginThrottle throttle, ILogger<Reauth> log)
{
    /// <param name="field">The request field the password came in, for the validation problem.</param>
    /// <returns>The user when the password is right; otherwise the answer to give.</returns>
    public async Task<(UserRow? User, IResult? Problem)> CheckAsync(
        HttpContext ctx, ClaimsPrincipal principal, string? password, string field = "password")
    {
        var user = await users.FindByIdAsync(principal.Id()!.Value);
        if (user is not { Kind: "local", PasswordHash: not null })
            return (null, TypedResults.Problem("account.no_password", statusCode: StatusCodes.Status409Conflict));
        var problem = await CheckAsync(ctx, user, password, field);
        return problem is null ? (user, null) : (null, problem);
    }

    /// <summary>Checks <paramref name="password"/> against a local account already loaded. Null when it is right.</summary>
    public async Task<IResult?> CheckAsync(HttpContext ctx, UserRow user, string? password, string field = "password")
    {
        var key = $"reauth:{user.Id}";
        LoginAttempt attempt;
        try
        {
            attempt = await throttle.BeginAsync(key);
        }
        catch (RedisException ex)
        {
            log.LogError(ex, "Throttle unavailable");
            return TypedResults.Problem("auth.unavailable", statusCode: StatusCodes.Status503ServiceUnavailable);
        }
        if (attempt.Blocked)
        {
            var seconds = (long)Math.Ceiling(attempt.RetryAfter.TotalSeconds);
            ctx.Response.Headers.RetryAfter = seconds.ToString();
            return TypedResults.Problem($"auth.too_many_attempts|{seconds}", statusCode: StatusCodes.Status429TooManyRequests,
                extensions: new Dictionary<string, object?> { ["retryAfterSeconds"] = seconds });
        }
        if (attempt.Delay > TimeSpan.Zero) await Task.Delay(attempt.Delay, ctx.RequestAborted);

        var pw = password ?? "";
        // An empty one is wrong without asking the hasher (Argon2 refuses to take it).
        if (pw.Length is 0 or > AuthEndpoints.MaxPasswordLength || hasher.Verify(pw, user.PasswordHash!) == PasswordVerification.Failed)
        {
            await throttle.FailAsync(key, attempt);
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { [field] = ["auth.wrong_password"] });
        }
        await throttle.ClearAsync(key);
        return null;
    }
}
