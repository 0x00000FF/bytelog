using System.Security.Claims;
using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Bytelog.Api.Security;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Mail;

public sealed record MailSettingsInput(
    string? Host, int? Port, string? Security, string? Username, string? Password, string? FromAddress, string? FromName);
public sealed record TestMailInput(string? To);
public sealed record EmailChangeInput(string? Email, string? Password);
public sealed record VerifyEmailInput(string? Token);
public sealed record VerifiedDto(string Email);
public sealed record EmailSentDto(bool Sent);

public static class MailEndpoints
{
    public static void MapMailEndpoints(this IEndpointRouteBuilder app, RouteGroupBuilder admin)
    {
        admin.MapGet("/settings/mail", async (Mailer mailer) => TypedResults.Ok(Mailer.ToDto(await mailer.GetAsync())));
        admin.MapPut("/settings/mail", PutSettings);
        admin.MapPost("/settings/mail/test", Test).RequireRateLimiting("mail");

        var me = app.MapGroup("/api/me/email").WithTags("Account").RequireAuthorization();
        me.MapGet("", (ClaimsPrincipal p, EmailVerification v) => v.GetAsync(p.Id()!.Value));
        me.MapPut("", Change).RequireRateLimiting("mail");
        me.MapPost("/resend", Resend).RequireRateLimiting("mail");
        me.MapDelete("/pending", async (ClaimsPrincipal p, EmailVerification v) => { await v.CancelPendingAsync(p.Id()!.Value); return TypedResults.NoContent(); });

        app.MapPost("/api/auth/verify-email", Verify).WithTags("Auth").RequireRateLimiting("mail");
    }

    private static async Task<Results<Ok<MailSettingsDto>, ValidationProblem>> PutSettings(MailSettingsInput input, Mailer mailer)
    {
        var errors = new Dictionary<string, string[]>();
        var host = input.Host?.Trim() ?? "";
        if (host.Length is 0 or > 255 || host.Any(char.IsWhiteSpace)) errors["host"] = ["mail.host"];
        if (input.Port is not (>= 1 and <= 65535)) errors["port"] = ["mail.port"];
        var security = input.Security ?? "";
        if (!MailSettings.SecurityModes.Contains(security)) errors["security"] = ["mail.security"];
        var from = input.FromAddress?.Trim() ?? "";
        if (!EmailVerification.IsValidAddress(from)) errors["fromAddress"] = ["mail.from"];
        var fromName = Text.PlainText.Normalize(input.FromName, singleLine: true);
        if (fromName.Length > 100) errors["fromName"] = ["mail.from_name|100"];
        var user = string.IsNullOrWhiteSpace(input.Username) ? null : input.Username.Trim();
        if (user is { Length: > 255 }) errors["username"] = ["mail.username"];
        if (input.Password is { Length: > 1000 }) errors["password"] = ["mail.password"];
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);
        var saved = await mailer.SetAsync(host, input.Port!.Value, security, user, input.Password, from, fromName.Length == 0 ? null : fromName);
        return TypedResults.Ok(Mailer.ToDto(saved));
    }

    private static async Task<IResult> Test(TestMailInput input, HttpContext ctx, Mailer mailer, Settings.SiteSettingsService settings)
    {
        var to = input.To?.Trim() ?? "";
        if (!EmailVerification.IsValidAddress(to))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["to"] = ["email.invalid"] });
        var mail = MailTemplates.Test(Http.Locales.Of(ctx), (await settings.GetSiteAsync()).Name);
        try
        {
            await mailer.SendAsync(to, mail.Subject, mail.Text, mail.Html, ctx.RequestAborted);
            return TypedResults.NoContent();
        }
        catch (MailNotConfiguredException)
        {
            return TypedResults.Problem("mail.not_configured", statusCode: StatusCodes.Status409Conflict);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            // The SMTP server's own words help the admin fix the settings; they carry no secrets.
            return TypedResults.Problem($"mail.send_failed|{e.Message.Replace('|', '/')}", statusCode: StatusCodes.Status502BadGateway);
        }
    }

    private static async Task<IResult> Change(
        EmailChangeInput input, HttpContext ctx, ClaimsPrincipal principal, UserRepository users, IPasswordHasher hasher, EmailVerification verification)
    {
        var user = await users.FindByIdAsync(principal.Id()!.Value);
        if (user is not { Kind: "local", PasswordHash: not null })
            return TypedResults.Problem("account.no_password", statusCode: StatusCodes.Status409Conflict);
        var pw = input.Password ?? "";
        if (pw.Length > AuthEndpoints.MaxPasswordLength || hasher.Verify(pw, user.PasswordHash) == PasswordVerification.Failed)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["password"] = ["auth.wrong_password"] });
        var email = input.Email?.Trim() ?? "";
        if (!EmailVerification.IsValidAddress(email))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["email"] = ["email.invalid"] });
        return Answer(await verification.RequestAsync(ctx, user.Id, email));
    }

    private static async Task<IResult> Resend(HttpContext ctx, ClaimsPrincipal principal, EmailVerification verification) =>
        Answer(await verification.SendAsync(ctx, principal.Id()!.Value));

    internal static IResult Answer(EmailVerification.Result result) => result switch
    {
        EmailVerification.Result.Sent => TypedResults.Ok(new EmailSentDto(true)),
        EmailVerification.Result.Taken => TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["email"] = ["email.taken"] }),
        EmailVerification.Result.NotConfigured => TypedResults.Problem("mail.not_configured", statusCode: StatusCodes.Status409Conflict),
        EmailVerification.Result.TooSoon => TypedResults.Problem($"email.too_soon|{(int)EmailVerification.ResendAfter.TotalSeconds}", statusCode: StatusCodes.Status429TooManyRequests),
        _ => TypedResults.Problem("mail.send_failed|", statusCode: StatusCodes.Status502BadGateway),
    };

    private static async Task<IResult> Verify(VerifyEmailInput input, EmailVerification verification)
    {
        var (result, email) = await verification.ConfirmAsync(input.Token ?? "");
        return result switch
        {
            EmailVerification.ConfirmResult.Ok => TypedResults.Ok(new VerifiedDto(email!)),
            EmailVerification.ConfirmResult.Expired => TypedResults.Problem("email.token_expired", statusCode: StatusCodes.Status410Gone),
            EmailVerification.ConfirmResult.Taken => TypedResults.Problem("email.taken", statusCode: StatusCodes.Status409Conflict),
            _ => TypedResults.Problem("email.token_invalid", statusCode: StatusCodes.Status400BadRequest),
        };
    }
}
