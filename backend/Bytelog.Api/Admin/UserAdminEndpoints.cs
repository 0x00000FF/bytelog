using System.Security.Claims;
using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Bytelog.Api.Security;
using Dapper;
using Microsoft.AspNetCore.Http.HttpResults;
using Npgsql;

namespace Bytelog.Api.Admin;

public sealed record UserAdminDto(
    string Username, string Name, string? AvatarUrl, string Kind, string? Provider, string? Email, bool IsAdmin,
    bool Suspended, bool TwoFactor, DateTime CreatedAt, DateTime? LastLoginAt, long Posts, long Comments, bool You, long Passkeys,
    bool EmailVerified, string? PendingEmail);

public sealed record UserAdminDetailDto(
    UserAdminDto User, IReadOnlyList<SessionDto> Sessions, IReadOnlyList<LoginEventDto> Logins, IReadOnlyList<IdentityDto> Identities);
public sealed record UserPageDto(IReadOnlyList<UserAdminDto> Items, int Page, int PageSize, long Total);
/// <param name="Password">The acting admin's own password: making someone an admin asks for it again.</param>
public sealed record RoleInput(bool Admin, string? Password = null);
public sealed record SuspendInput(bool Suspended);
/// <param name="Password">The acting admin's own password.</param>
public sealed record AdminPasswordInput(string? NewPassword, string? Password = null);

/// <summary>User management: roles, suspension, sessions, password reset and 2FA reset.</summary>
public static class UserAdminEndpoints
{
    public static void MapUserAdminEndpoints(this RouteGroupBuilder admin)
    {
        admin.MapGet("/users", List);
        admin.MapGet("/users/{username}", Detail);
        admin.MapGet("/users/{username}/logins/{id:long}", LoginDetail);
        admin.MapPut("/users/{username}/role", SetRole);
        admin.MapPut("/users/{username}/suspended", SetSuspended);
        admin.MapPost("/users/{username}/sessions/revoke", RevokeSessions);
        admin.MapPut("/users/{username}/password", SetPassword);
        admin.MapDelete("/users/{username}/2fa", ResetTwoFactor);
        admin.MapDelete("/users/{username}/passkeys", DeletePasskeys);
        admin.MapPost("/users/{username}/email/verify", MarkEmailVerified);
        admin.MapDelete("/users/{username}/identities/{id:long}", UnlinkIdentity);
    }

    /// <summary>Removes a linked identity. Unlike the user's own request, it may leave no way to sign in.</summary>
    private static async Task<IResult> UnlinkIdentity(string username, long id, NpgsqlDataSource db, IdentityRepository identities)
    {
        await using var conn = await db.OpenConnectionAsync();
        if (await FindAsync(conn, username) is not { } r) return TypedResults.NotFound();
        return await identities.UnlinkAsync(r.Id, id, enforceWayIn: false) == IdentityRepository.UnlinkResult.Unlinked
            ? TypedResults.NoContent()
            : TypedResults.NotFound();
    }

    private sealed class Row
    {
        public long Id { get; init; }
        public string Username { get; init; } = "";
        public string? DisplayName { get; init; }
        public Guid? AvatarFileId { get; init; }
        public string? ExternalAvatarUrl { get; init; }
        public string Kind { get; init; } = "local";
        public string? Provider { get; init; }
        public string? Email { get; init; }
        public bool IsAdmin { get; init; }
        public bool Suspended { get; init; }
        public bool TwoFactor { get; init; }
        public DateTime CreatedAt { get; init; }
        public DateTime? LastLoginAt { get; init; }
        public long Posts { get; init; }
        public long Comments { get; init; }
        public long Passkeys { get; init; }
        public bool EmailVerified { get; init; }
        public string? PendingEmail { get; init; }
    }

    private const string Select = """
        SELECT u.id, u.username, u.display_name, u.avatar_file_id, u.external_avatar_url, u.kind, u.provider, u.email,
               u.is_admin, u.suspended_at IS NOT NULL AS suspended, u.totp_enabled_at IS NOT NULL AS two_factor, u.created_at,
               (SELECT max(l.at) FROM login_events l WHERE l.user_id = u.id AND l.result = 'success') AS last_login_at,
               (SELECT count(*) FROM entries e WHERE e.author_id = u.id AND e.parent_id IS NULL AND e.kind = 'post' AND e.deleted_at IS NULL) AS posts,
               (SELECT count(*) FROM entries e WHERE e.author_id = u.id AND e.parent_id IS NOT NULL AND e.deleted_at IS NULL) AS comments,
               (SELECT count(*) FROM passkeys k WHERE k.user_id = u.id) AS passkeys,
               u.email_verified_at IS NOT NULL AS email_verified, u.pending_email
        FROM users u
        """;

    private static UserAdminDto ToDto(Row r, long? me)
    {
        var author = Entries.AuthorDto.Of(r.Username, r.DisplayName, r.AvatarFileId, r.Kind, r.Provider, r.ExternalAvatarUrl);
        // Admins see a guest's name as typed, not the masked list form.
        var name = r.Kind == "guest" ? (r.DisplayName ?? r.Username) : author.Name;
        return new UserAdminDto(r.Username, name, author.AvatarUrl, r.Kind, r.Provider, r.Email, r.IsAdmin, r.Suspended,
            r.TwoFactor, r.CreatedAt, r.LastLoginAt, r.Posts, r.Comments, r.Id == me, r.Passkeys, r.EmailVerified, r.PendingEmail);
    }

    private static async Task<Results<Ok<UserPageDto>, ValidationProblem>> List(
        string? q, string? kind, string? status, int? page, int? pageSize, ClaimsPrincipal me, NpgsqlDataSource db)
    {
        var p = page ?? 1;
        var s = pageSize ?? 30;
        if (p is < 1 or > 10_000 || s is < 1 or > 100)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["page"] = ["page.invalid|10000|100"] });
        var k = kind is "local" or "external" or "guest" ? kind : null;
        bool? suspended = status switch { "active" => false, "suspended" => true, _ => null };
        var pattern = string.IsNullOrWhiteSpace(q) ? null
            : "%" + q.Trim().Replace(@"\", @"\\").Replace("%", @"\%").Replace("_", @"\_") + "%";
        const string where = """
            WHERE (@k::text IS NULL OR u.kind = @k::text)
              AND (@suspended::boolean IS NULL OR (u.suspended_at IS NOT NULL) = @suspended::boolean)
              AND (@pattern::text IS NULL OR u.username ILIKE @pattern::text OR u.display_name ILIKE @pattern::text
                   OR u.email ILIKE @pattern::text)
            """;
        var args = new { k, suspended, pattern, offset = (p - 1) * s, limit = s };
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<Row>($"{Select} {where} ORDER BY u.is_admin DESC, u.created_at DESC, u.id DESC OFFSET @offset LIMIT @limit", args);
        var total = await conn.ExecuteScalarAsync<long>($"SELECT count(*) FROM users u {where}", args);
        return TypedResults.Ok(new UserPageDto(rows.Select(r => ToDto(r, me.Id())).ToList(), p, s, total));
    }

    private static async Task<Row?> FindAsync(NpgsqlConnection conn, string username) =>
        await conn.QuerySingleOrDefaultAsync<Row>($"{Select} WHERE lower(u.username) = lower(@username)", new { username });

    private static async Task<Results<Ok<UserAdminDetailDto>, NotFound>> Detail(
        string username, ClaimsPrincipal me, NpgsqlDataSource db, SessionStore sessions, LoginEvents events, IdentityRepository identities)
    {
        await using var conn = await db.OpenConnectionAsync();
        if (await FindAsync(conn, username) is not { } r) return TypedResults.NotFound();
        var (logins, _) = await events.ListAsync(r.Id, 0, 30);
        return TypedResults.Ok(new UserAdminDetailDto(ToDto(r, me.Id()), await sessions.ListAsync(r.Id, null), logins,
            await identities.ListAsync(r.Id)));
    }

    private static async Task<IResult> LoginDetail(string username, long id, NpgsqlDataSource db, LoginEvents events)
    {
        await using var conn = await db.OpenConnectionAsync();
        if (await FindAsync(conn, username) is not { } r) return TypedResults.NotFound();
        return await events.GetAsync(r.Id, id, forAdmin: true) is { } d ? TypedResults.Ok(d) : TypedResults.NotFound();
    }

    private static async Task<IResult> SetRole(
        string username, RoleInput input, HttpContext ctx, ClaimsPrincipal me, NpgsqlDataSource db, SessionStore sessions, Reauth reauth)
    {
        await using var conn = await db.OpenConnectionAsync();
        if (await FindAsync(conn, username) is not { } r) return TypedResults.NotFound();
        if (r.Id == me.Id()) return TypedResults.Problem("admin.self", statusCode: StatusCodes.Status409Conflict);
        if (r.Kind == "guest") return TypedResults.Problem("admin.guest", statusCode: StatusCodes.Status409Conflict);
        // A new admin can do everything this one can, backups and removing the install included:
        // a session alone must not be enough to make one.
        if (input.Admin && !r.IsAdmin && (await reauth.CheckAsync(ctx, me, input.Password)).Problem is { } denied) return denied;
        await conn.ExecuteAsync("UPDATE users SET is_admin = @admin WHERE id = @id", new { admin = input.Admin, id = r.Id });
        await sessions.ForgetUserAsync(r.Id);
        return TypedResults.Ok(ToDto((await FindAsync(conn, username))!, me.Id()));
    }

    private static async Task<IResult> SetSuspended(
        string username, SuspendInput input, ClaimsPrincipal me, NpgsqlDataSource db, SessionStore sessions)
    {
        await using var conn = await db.OpenConnectionAsync();
        if (await FindAsync(conn, username) is not { } r) return TypedResults.NotFound();
        if (r.Id == me.Id()) return TypedResults.Problem("admin.self", statusCode: StatusCodes.Status409Conflict);
        if (r.Kind == "guest") return TypedResults.Problem("admin.guest", statusCode: StatusCodes.Status409Conflict);
        if (input.Suspended && r.IsAdmin) return TypedResults.Problem("admin.suspend_admin", statusCode: StatusCodes.Status409Conflict);
        await conn.ExecuteAsync(
            "UPDATE users SET suspended_at = CASE WHEN @suspended THEN coalesce(suspended_at, now()) END WHERE id = @id",
            new { suspended = input.Suspended, id = r.Id });
        if (input.Suspended) await sessions.RevokeAllAsync(r.Id);
        return TypedResults.Ok(ToDto((await FindAsync(conn, username))!, me.Id()));
    }

    private static async Task<IResult> RevokeSessions(string username, NpgsqlDataSource db, SessionStore sessions)
    {
        await using var conn = await db.OpenConnectionAsync();
        if (await FindAsync(conn, username) is not { } r) return TypedResults.NotFound();
        await sessions.RevokeAllAsync(r.Id);
        return TypedResults.NoContent();
    }

    private static async Task<IResult> SetPassword(
        string username, AdminPasswordInput input, HttpContext ctx, ClaimsPrincipal me, NpgsqlDataSource db, UserRepository users,
        IPasswordHasher hasher, SessionStore sessions, Reauth reauth)
    {
        await using var conn = await db.OpenConnectionAsync();
        if (await FindAsync(conn, username) is not { } r) return TypedResults.NotFound();
        // One's own password changes on the account page, which asks for the current one.
        if (r.Id == me.Id()) return TypedResults.Problem("admin.self", statusCode: StatusCodes.Status409Conflict);
        if (r.Kind != "local") return TypedResults.Problem("account.no_password", statusCode: StatusCodes.Status409Conflict);
        var pw = input.NewPassword ?? "";
        if (pw.Length is < AuthEndpoints.MinPasswordLength or > AuthEndpoints.MaxPasswordLength)
            return TypedResults.ValidationProblem(new Dictionary<string, string[]>
            {
                ["newPassword"] = [$"auth.password_length|{AuthEndpoints.MinPasswordLength}|{AuthEndpoints.MaxPasswordLength}"],
            });
        // Whoever sets an account's password can sign in as it: the acting admin's password is asked again.
        if ((await reauth.CheckAsync(ctx, me, input.Password)).Problem is { } denied) return denied;
        await users.ChangePasswordAsync(r.Id, hasher.Hash(pw));
        await sessions.RevokeAllAsync(r.Id);
        return TypedResults.NoContent();
    }

    /// <summary>Confirms the address waiting for confirmation (or the current one) without the link.</summary>
    private static async Task<IResult> MarkEmailVerified(string username, ClaimsPrincipal me, NpgsqlDataSource db)
    {
        await using var conn = await db.OpenConnectionAsync();
        if (await FindAsync(conn, username) is not { } r) return TypedResults.NotFound();
        if (r.Kind != "local") return TypedResults.Problem("account.no_password", statusCode: StatusCodes.Status409Conflict);
        try
        {
            var n = await conn.ExecuteAsync("""
                UPDATE users SET email = coalesce(pending_email, email), pending_email = NULL, email_verified_at = now()
                WHERE id = @id AND coalesce(pending_email, email) IS NOT NULL
                """, new { id = r.Id });
            if (n == 0) return TypedResults.Problem("email.none", statusCode: StatusCodes.Status409Conflict);
        }
        catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            return TypedResults.Problem("email.taken", statusCode: StatusCodes.Status409Conflict);
        }
        return TypedResults.Ok(ToDto((await FindAsync(conn, username))!, me.Id()));
    }

    private static async Task<IResult> DeletePasskeys(string username, NpgsqlDataSource db, PasskeyService passkeys)
    {
        await using var conn = await db.OpenConnectionAsync();
        if (await FindAsync(conn, username) is not { } r) return TypedResults.NotFound();
        await passkeys.DeleteAllAsync(r.Id);
        return TypedResults.NoContent();
    }

    private static async Task<IResult> ResetTwoFactor(string username, ClaimsPrincipal me, NpgsqlDataSource db, TwoFactorService twoFactor)
    {
        await using var conn = await db.OpenConnectionAsync();
        if (await FindAsync(conn, username) is not { } r) return TypedResults.NotFound();
        // One's own two-step verification is turned off on the account page, with the password.
        if (r.Id == me.Id()) return TypedResults.Problem("admin.self", statusCode: StatusCodes.Status409Conflict);
        await twoFactor.DisableAsync(r.Id);
        return TypedResults.NoContent();
    }
}
