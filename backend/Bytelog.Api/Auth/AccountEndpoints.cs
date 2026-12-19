using System.Security.Claims;
using Bytelog.Api.Data;
using Bytelog.Api.Security;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Auth;

public sealed record TwoFactorStateDto(bool Enabled, int RecoveryCodesLeft);
public sealed record SecurityDto(string Kind, string? Provider, bool HasPassword, TwoFactorStateDto TwoFactor, int Passkeys);
public sealed record PasskeyOptionsInput(string? Password);
public sealed record PasskeyCreateInput(string? FlowId, string? Name, Fido2NetLib.AuthenticatorAttestationRawResponse? Credential);
public sealed record PasskeyRenameInput(string? Name);
public sealed record PasswordChangeInput(string? CurrentPassword, string? NewPassword);
public sealed record PasswordInput(string? Password);
public sealed record RecoveryCodesDto(string[] RecoveryCodes);
public sealed record LinkStartDto(string Url);
public sealed record LoginPageDto(IReadOnlyList<LoginEventDto> Items, int Page, int PageSize, long Total);

/// <summary>The signed-in user's own security: password, two-step verification, sessions, sign-in history.</summary>
public static class AccountEndpoints
{
    public static void MapAccountEndpoints(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api/me").WithTags("Account").RequireAuthorization();
        g.MapGet("/security", Security);
        g.MapPut("/password", ChangePassword);
        g.MapPost("/2fa/setup", SetupTwoFactor);
        g.MapPost("/2fa/enable", EnableTwoFactor);
        g.MapPost("/2fa/disable", DisableTwoFactor);
        g.MapPost("/2fa/recovery-codes", NewRecoveryCodes);
        g.MapGet("/sessions", Sessions);
        g.MapDelete("/sessions/{id:guid}", RevokeSession);
        g.MapPost("/sessions/revoke-others", RevokeOtherSessions);
        g.MapGet("/logins", Logins);
        g.MapGet("/logins/{id:long}", async Task<Results<Ok<LoginDetailDto>, NotFound>> (long id, ClaimsPrincipal p, LoginEvents events) =>
            await events.GetAsync(p.Id()!.Value, id, forAdmin: false) is { } d ? TypedResults.Ok(d) : TypedResults.NotFound());
        g.MapGet("/passkeys", (ClaimsPrincipal p, PasskeyService passkeys) => passkeys.ListAsync(p.Id()!.Value));
        g.MapPost("/passkeys/options", PasskeyOptions);
        g.MapPost("/passkeys", AddPasskey);
        g.MapPatch("/passkeys/{id:long}", RenamePasskey);
        g.MapDelete("/passkeys/{id:long}", DeletePasskey);
        g.MapGet("/identities", (ClaimsPrincipal p, IdentityRepository identities) => identities.ListAsync(p.Id()!.Value));
        g.MapPost("/identities/{provider}/link", StartLink);
        g.MapDelete("/identities/{id:long}", Unlink);
    }

    /// <summary>
    /// Starts linking an identity: password accounts confirm the password first. Answers the URL to
    /// send the browser to; it leaves for the provider from there.
    /// </summary>
    private static async Task<IResult> StartLink(
        string provider, PasswordInput input, ClaimsPrincipal principal, UserRepository users, IPasswordHasher hasher,
        IdentityRepository identities, LinkTickets tickets, OAuthCredentialStore credentials, Settings.SiteSettingsService settings)
    {
        var user = await users.FindByIdAsync(principal.Id()!.Value);
        if (user is null) return TypedResults.NotFound();
        if (!(await ExternalAuthEndpoints.SignInEnabledAsync(credentials, settings)).Any(p => p.Key == provider))
            return TypedResults.Problem("sso.unavailable", statusCode: StatusCodes.Status409Conflict);
        if (user.Kind == "local")
        {
            var pw = input.Password ?? "";
            if (pw.Length > AuthEndpoints.MaxPasswordLength || hasher.Verify(pw, user.PasswordHash!) == PasswordVerification.Failed)
                return Invalid("password", "auth.wrong_password");
        }
        else if (user.Kind != "external")
        {
            return TypedResults.Problem("account.no_password", statusCode: StatusCodes.Status409Conflict);
        }
        if (await identities.HasProviderAsync(user.Id, provider))
            return TypedResults.Problem("sso.provider_linked", statusCode: StatusCodes.Status409Conflict);
        var ticket = tickets.Issue(new SsoLink(provider, user.Id, SessionStore.CurrentId(principal)!.Value));
        return TypedResults.Ok(new LinkStartDto($"/api/auth/external/{provider}/link?ticket={ticket}"));
    }

    private static async Task<IResult> Unlink(long id, ClaimsPrincipal principal, IdentityRepository identities) =>
        await identities.UnlinkAsync(principal.Id()!.Value, id, enforceWayIn: true) switch
        {
            IdentityRepository.UnlinkResult.Unlinked => TypedResults.NoContent(),
            IdentityRepository.UnlinkResult.LastMethod => TypedResults.Problem("sso.last_method", statusCode: StatusCodes.Status409Conflict),
            _ => TypedResults.NotFound(),
        };

    private static async Task<Results<Ok<SecurityDto>, NotFound>> Security(
        ClaimsPrincipal principal, UserRepository users, TwoFactorService twoFactor, PasskeyService passkeys)
    {
        if (await users.FindByIdAsync(principal.Id()!.Value) is not { } u) return TypedResults.NotFound();
        var left = u.TwoFactor ? await twoFactor.RecoveryCodesLeftAsync(u.Id) : 0;
        return TypedResults.Ok(new SecurityDto(u.Kind, u.Provider, u.Kind == "local", new TwoFactorStateDto(u.TwoFactor, left),
            await passkeys.CountAsync(u.Id)));
    }

    /// <summary>Starts adding a passkey. Password accounts confirm the password first.</summary>
    private static async Task<IResult> PasskeyOptions(
        PasskeyOptionsInput input, HttpContext ctx, ClaimsPrincipal principal, UserRepository users, IPasswordHasher hasher,
        PasskeyService passkeys, Users.ProfileRepository profiles)
    {
        var user = await users.FindByIdAsync(principal.Id()!.Value);
        if (user is null) return TypedResults.NotFound();
        if (user.Kind == "local")
        {
            var pw = input.Password ?? "";
            if (pw.Length > AuthEndpoints.MaxPasswordLength || hasher.Verify(pw, user.PasswordHash!) == PasswordVerification.Failed)
                return Invalid("password", "auth.wrong_password");
        }
        else if (user.Kind != "external")
        {
            return TypedResults.Problem("account.no_password", statusCode: StatusCodes.Status409Conflict);
        }
        var display = (await profiles.GetAsync(user.Id))?.DisplayName is { Length: > 0 } d ? d : user.Username;
        var challenge = await passkeys.BeginRegistrationAsync(ctx, user.Id, user.Username, display);
        return challenge is null
            ? TypedResults.Problem($"passkey.too_many|{PasskeyService.MaxPerUser}", statusCode: StatusCodes.Status409Conflict)
            : TypedResults.Ok(challenge);
    }

    private static async Task<IResult> AddPasskey(PasskeyCreateInput input, HttpContext ctx, ClaimsPrincipal principal, PasskeyService passkeys)
    {
        var name = Text.PlainText.Normalize(input.Name, singleLine: true);
        if (name.Length == 0 || Text.PlainText.Length(name) > PasskeyService.MaxNameLength)
            return Invalid("name", $"passkey.name|{PasskeyService.MaxNameLength}");
        if (input.FlowId is null || input.Credential is null) return Invalid("credential", "passkey.invalid");
        var (result, dto) = await passkeys.FinishRegistrationAsync(ctx, principal.Id()!.Value, input.FlowId, input.Credential, name);
        return result switch
        {
            PasskeyService.FinishResult.Ok => TypedResults.Ok(dto),
            PasskeyService.FinishResult.Expired => TypedResults.Problem("passkey.expired", statusCode: StatusCodes.Status409Conflict),
            PasskeyService.FinishResult.Duplicate => TypedResults.Problem("passkey.duplicate", statusCode: StatusCodes.Status409Conflict),
            _ => Invalid("credential", "passkey.invalid"),
        };
    }

    private static async Task<IResult> RenamePasskey(long id, PasskeyRenameInput input, ClaimsPrincipal principal, PasskeyService passkeys)
    {
        var name = Text.PlainText.Normalize(input.Name, singleLine: true);
        if (name.Length == 0 || Text.PlainText.Length(name) > PasskeyService.MaxNameLength)
            return Invalid("name", $"passkey.name|{PasskeyService.MaxNameLength}");
        return await passkeys.RenameAsync(principal.Id()!.Value, id, name) ? TypedResults.NoContent() : TypedResults.NotFound();
    }

    /// <summary>Deletes a passkey, unless it is the account's last way to sign in.</summary>
    private static async Task<IResult> DeletePasskey(long id, ClaimsPrincipal principal, PasskeyService passkeys, IdentityRepository identities)
    {
        var userId = principal.Id()!.Value;
        var (hasPassword, count, linked) = await identities.WaysInAsync(userId);
        if (!IdentityRules.CanRemove(hasPassword, count - 1, linked) && (await passkeys.ListAsync(userId)).Any(p => p.Id == id))
            return TypedResults.Problem("sso.last_method", statusCode: StatusCodes.Status409Conflict);
        return await passkeys.DeleteAsync(userId, id) ? TypedResults.NoContent() : TypedResults.NotFound();
    }

    private static async Task<IResult> ChangePassword(
        PasswordChangeInput input, ClaimsPrincipal principal, UserRepository users, IPasswordHasher hasher, SessionStore sessions)
    {
        var (user, problem) = await LocalUserAsync(principal, users);
        if (problem is not null) return problem;

        var current = input.CurrentPassword ?? "";
        var next = input.NewPassword ?? "";
        if (current.Length > AuthEndpoints.MaxPasswordLength || hasher.Verify(current, user!.PasswordHash!) == PasswordVerification.Failed)
            return Invalid("currentPassword", "auth.wrong_password");
        if (next.Length is < AuthEndpoints.MinPasswordLength or > AuthEndpoints.MaxPasswordLength)
            return Invalid("newPassword", $"auth.password_length|{AuthEndpoints.MinPasswordLength}|{AuthEndpoints.MaxPasswordLength}");
        if (next == current) return Invalid("newPassword", "auth.password_same");

        await users.ChangePasswordAsync(user.Id, hasher.Hash(next));
        await sessions.RevokeAllAsync(user.Id, keep: SessionStore.CurrentId(principal));
        return TypedResults.NoContent();
    }

    private static async Task<IResult> SetupTwoFactor(
        PasswordInput input, ClaimsPrincipal principal, UserRepository users, IPasswordHasher hasher, TwoFactorService twoFactor)
    {
        var (user, problem) = await CheckPasswordAsync(principal, users, hasher, input.Password);
        if (problem is not null) return problem;
        return TypedResults.Ok(await twoFactor.BeginSetupAsync(user!.Id, user.Username));
    }

    private static async Task<IResult> EnableTwoFactor(
        TwoFactorCodeInput input, ClaimsPrincipal principal, UserRepository users, TwoFactorService twoFactor)
    {
        var (user, problem) = await LocalUserAsync(principal, users);
        if (problem is not null) return problem;
        var (result, codes) = await twoFactor.EnableAsync(user!.Id, input.Code ?? "");
        return result switch
        {
            TwoFactorService.EnableResult.Ok => TypedResults.Ok(new RecoveryCodesDto(codes)),
            TwoFactorService.EnableResult.NoSetup => TypedResults.Problem("auth.2fa_no_setup", statusCode: StatusCodes.Status409Conflict),
            _ => Invalid("code", "auth.2fa_invalid"),
        };
    }

    private static async Task<IResult> DisableTwoFactor(
        PasswordInput input, ClaimsPrincipal principal, UserRepository users, IPasswordHasher hasher, TwoFactorService twoFactor)
    {
        var (user, problem) = await CheckPasswordAsync(principal, users, hasher, input.Password);
        if (problem is not null) return problem;
        await twoFactor.DisableAsync(user!.Id);
        return TypedResults.NoContent();
    }

    private static async Task<IResult> NewRecoveryCodes(
        PasswordInput input, ClaimsPrincipal principal, UserRepository users, IPasswordHasher hasher, TwoFactorService twoFactor)
    {
        var (user, problem) = await CheckPasswordAsync(principal, users, hasher, input.Password);
        if (problem is not null) return problem;
        if (!user!.TwoFactor) return TypedResults.Problem("auth.2fa_no_setup", statusCode: StatusCodes.Status409Conflict);
        return TypedResults.Ok(new RecoveryCodesDto(await twoFactor.NewRecoveryCodesAsync(user.Id)));
    }

    private static async Task<Ok<IReadOnlyList<SessionDto>>> Sessions(ClaimsPrincipal principal, SessionStore sessions) =>
        TypedResults.Ok(await sessions.ListAsync(principal.Id()!.Value, SessionStore.CurrentId(principal)));

    private static async Task<Results<NoContent, NotFound>> RevokeSession(Guid id, ClaimsPrincipal principal, SessionStore sessions) =>
        await sessions.RevokeAsync(principal.Id()!.Value, id) ? TypedResults.NoContent() : TypedResults.NotFound();

    private static async Task<NoContent> RevokeOtherSessions(ClaimsPrincipal principal, SessionStore sessions)
    {
        await sessions.RevokeAllAsync(principal.Id()!.Value, keep: SessionStore.CurrentId(principal));
        return TypedResults.NoContent();
    }

    private static async Task<Results<Ok<LoginPageDto>, ValidationProblem>> Logins(
        int? page, int? pageSize, ClaimsPrincipal principal, LoginEvents events)
    {
        var p = page ?? 1;
        var s = pageSize ?? 20;
        if (p is < 1 or > 10_000 || s is < 1 or > 100) return Invalid("page", "page.invalid|10000|100");
        var (items, total) = await events.ListAsync(principal.Id()!.Value, (p - 1) * s, s);
        return TypedResults.Ok(new LoginPageDto(items, p, s, total));
    }

    /// <summary>The signed-in user when it has a password (a local account); 409 for SNS accounts.</summary>
    private static async Task<(UserRow? User, ProblemHttpResult? Problem)> LocalUserAsync(ClaimsPrincipal principal, UserRepository users)
    {
        var user = await users.FindByIdAsync(principal.Id()!.Value);
        return user is { Kind: "local", PasswordHash: not null }
            ? (user, null)
            : (null, TypedResults.Problem("account.no_password", statusCode: StatusCodes.Status409Conflict));
    }

    private static async Task<(UserRow? User, IResult? Problem)> CheckPasswordAsync(
        ClaimsPrincipal principal, UserRepository users, IPasswordHasher hasher, string? password)
    {
        var (user, problem) = await LocalUserAsync(principal, users);
        if (problem is not null) return (null, problem);
        var pw = password ?? "";
        if (pw.Length > AuthEndpoints.MaxPasswordLength || hasher.Verify(pw, user!.PasswordHash!) == PasswordVerification.Failed)
            return (null, Invalid("password", "auth.wrong_password"));
        return (user, null);
    }

    private static ValidationProblem Invalid(string key, string code) =>
        TypedResults.ValidationProblem(new Dictionary<string, string[]> { [key] = [code] });
}
