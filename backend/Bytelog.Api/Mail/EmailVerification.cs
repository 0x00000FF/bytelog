using System.Security.Cryptography;
using Dapper;
using Npgsql;
using StackExchange.Redis;

namespace Bytelog.Api.Mail;

public sealed record EmailStateDto(string? Email, bool Verified, string? Pending);

/// <summary>
/// Email addresses of local accounts, confirmed by a one-time link (24 hours). A new address waits in
/// pending_email, so a typo never replaces a confirmed one.
/// </summary>
public sealed class EmailVerification(NpgsqlDataSource db, Mailer mailer, IConnectionMultiplexer redis, Settings.SiteSettingsService settings,
    ILogger<EmailVerification> log)
{
    public static readonly TimeSpan Lifetime = TimeSpan.FromHours(24);
    public static readonly TimeSpan ResendAfter = TimeSpan.FromMinutes(1);

    public async Task<EmailStateDto> GetAsync(long userId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleAsync<EmailStateDto>(
            "SELECT email AS Email, email_verified_at IS NOT NULL AS Verified, pending_email AS Pending FROM users WHERE id = @userId",
            new { userId });
    }

    public enum Result { Sent, Taken, NotConfigured, TooSoon, Failed }

    /// <summary>Whether a local account other than <paramref name="exceptUserId"/> has confirmed this address.</summary>
    public async Task<bool> IsTakenAsync(string email, long exceptUserId = 0)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<bool>("""
            SELECT EXISTS (SELECT 1 FROM users WHERE kind = 'local' AND email_verified_at IS NOT NULL
                           AND lower(email) = lower(@email) AND id <> @exceptUserId)
            """, new { email, exceptUserId });
    }

    /// <summary>Sets <paramref name="email"/> as the address waiting for confirmation and mails the link.</summary>
    public async Task<Result> RequestAsync(HttpContext ctx, long userId, string email)
    {
        await using (var conn = await db.OpenConnectionAsync())
        {
            var taken = await conn.ExecuteScalarAsync<bool>("""
                SELECT EXISTS (SELECT 1 FROM users WHERE kind = 'local' AND email_verified_at IS NOT NULL
                               AND lower(email) = lower(@email) AND id <> @userId)
                """, new { email, userId });
            if (taken) return Result.Taken;
            await conn.ExecuteAsync("""
                UPDATE users SET pending_email = CASE WHEN email_verified_at IS NOT NULL AND lower(email) = lower(@email) THEN NULL ELSE @email END
                WHERE id = @userId
                """, new { email, userId });
        }
        return await SendAsync(ctx, userId);
    }

    /// <summary>(Re)sends the link for the address waiting for confirmation (or an unconfirmed current one).</summary>
    public async Task<Result> SendAsync(HttpContext ctx, long userId)
    {
        var state = await GetAsync(userId);
        var target = state.Pending ?? (state.Verified ? null : state.Email);
        if (target is null) return Result.Sent;
        if (await mailer.GetAsync() is null) return Result.NotConfigured;
        // Once a minute per address: a new address can be mailed right after the old one was.
        var throttleKey = $"bytelog:mail:verify:{userId}:{Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(target.ToLowerInvariant())))[..16]}";
        if (!await redis.GetDatabase().StringSetAsync(throttleKey, 1, ResendAfter, When.NotExists))
            return Result.TooSoon;

        var token = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        await using (var conn = await db.OpenConnectionAsync())
        {
            await conn.ExecuteAsync("""
                DELETE FROM email_tokens WHERE user_id = @userId AND used_at IS NULL;
                INSERT INTO email_tokens (token_hash, user_id, email, expires_at) VALUES (@hash, @userId, @target, now() + @lifetime);
                """, new { hash = SHA256.HashData(System.Text.Encoding.ASCII.GetBytes(token)), userId, target, lifetime = Lifetime });
        }
        var site = await settings.GetSiteAsync();
        var link = $"{Http.Locales.Origin(ctx, site.SiteUrl)}/verify-email?token={token}";
        var mail = MailTemplates.Verify(Http.Locales.Of(ctx), site.Name, link);
        try
        {
            await mailer.SendAsync(target, mail.Subject, mail.Text, mail.Html, ctx.RequestAborted);
            return Result.Sent;
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogWarning(e, "Verification mail to user {UserId} failed", userId);
            await redis.GetDatabase().KeyDeleteAsync(throttleKey);
            return Result.Failed;
        }
    }

    public enum ConfirmResult { Ok, Invalid, Expired, Taken }

    public async Task<(ConfirmResult Result, string? Email)> ConfirmAsync(string token)
    {
        if (token.Length is < 20 or > 100) return (ConfirmResult.Invalid, null);
        var hash = SHA256.HashData(System.Text.Encoding.ASCII.GetBytes(token));
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var row = await conn.QuerySingleOrDefaultAsync<(long UserId, string Email, bool Expired, bool Used)>("""
            SELECT user_id, email, expires_at < now() AS expired, used_at IS NOT NULL AS used
            FROM email_tokens WHERE token_hash = @hash FOR UPDATE
            """, new { hash }, tx);
        if (row == default || row.Used) return (ConfirmResult.Invalid, null);
        if (row.Expired) return (ConfirmResult.Expired, null);
        var taken = await conn.ExecuteScalarAsync<bool>("""
            SELECT EXISTS (SELECT 1 FROM users WHERE kind = 'local' AND email_verified_at IS NOT NULL
                           AND lower(email) = lower(@Email) AND id <> @UserId)
            """, new { row.Email, row.UserId }, tx);
        if (taken) return (ConfirmResult.Taken, null);
        await conn.ExecuteAsync("""
            UPDATE email_tokens SET used_at = now() WHERE token_hash = @hash;
            UPDATE users SET email = @Email, email_verified_at = now(),
                             pending_email = CASE WHEN lower(pending_email) = lower(@Email) THEN NULL ELSE pending_email END
            WHERE id = @UserId;
            """, new { hash, row.Email, row.UserId }, tx);
        await tx.CommitAsync();
        return (ConfirmResult.Ok, row.Email);
    }

    public async Task CancelPendingAsync(long userId)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            UPDATE users SET pending_email = NULL WHERE id = @userId;
            DELETE FROM email_tokens WHERE user_id = @userId AND used_at IS NULL;
            """, new { userId });
    }

    /// <summary>Whether the user may post and comment: always, unless the site requires a confirmed address of local accounts.</summary>
    public async Task<bool> MayWriteAsync(long userId, bool isAdmin)
    {
        if (isAdmin || !(await settings.GetSiteAsync()).RequireEmailVerification) return true;
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<bool>(
            "SELECT kind <> 'local' OR email_verified_at IS NOT NULL FROM users WHERE id = @userId", new { userId });
    }

    public static bool IsValidAddress(string email) =>
        email.Length is > 3 and <= 254 && System.Net.Mail.MailAddress.TryCreate(email, out var a) && a.Address == email && email.Contains('.');
}
