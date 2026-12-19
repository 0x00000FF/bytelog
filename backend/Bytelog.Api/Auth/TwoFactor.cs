using System.Text;
using Bytelog.Api.Security;
using Dapper;
using Microsoft.AspNetCore.DataProtection;
using Npgsql;
using QRCoder;

namespace Bytelog.Api.Auth;

public sealed record TwoFactorSetupDto(string Secret, string Uri, string Qr);

/// <summary>
/// Two-step verification with an authenticator app (TOTP) and one-time recovery codes. The secret is
/// sealed with <see cref="SecretBox"/> (the key is not in the database).
/// </summary>
public sealed class TwoFactorService(NpgsqlDataSource db, SecretBox box, TimeProvider clock, Settings.SiteSettingsService settings)
{
    private static string Aad(long userId) => $"bytelog:totp:{userId}";

    /// <summary>A new secret, kept aside until <see cref="EnableAsync"/> sees a code from it.</summary>
    public async Task<TwoFactorSetupDto> BeginSetupAsync(long userId, string username)
    {
        var secret = Totp.NewSecret();
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("UPDATE users SET totp_pending = @sealedValue WHERE id = @userId",
            new { userId, sealedValue = box.Seal(secret, Aad(userId)) });
        var uri = Totp.Uri((await settings.GetSiteAsync()).Name, username, secret);
        using var qr = QRCodeGenerator.GenerateQrCode(uri, QRCodeGenerator.ECCLevel.M);
        var png = new PngByteQRCode(qr).GetGraphic(6);
        return new TwoFactorSetupDto(Base32.Encode(secret), uri, $"data:image/png;base64,{Convert.ToBase64String(png)}");
    }

    public enum EnableResult { Ok, NoSetup, WrongCode }

    /// <summary>Turns 2FA on when <paramref name="code"/> matches the pending secret; returns fresh recovery codes.</summary>
    public async Task<(EnableResult Result, string[] RecoveryCodes)> EnableAsync(long userId, string code)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var pending = await conn.ExecuteScalarAsync<byte[]?>(
            "SELECT totp_pending FROM users WHERE id = @userId FOR UPDATE", new { userId }, tx);
        if (pending is null) return (EnableResult.NoSetup, []);
        var secret = box.Open(pending, Aad(userId));
        if (Totp.Verify(secret, code, clock.GetUtcNow(), null) is not { } step) return (EnableResult.WrongCode, []);

        await conn.ExecuteAsync("""
            UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_enabled_at = now(), totp_last_step = @step
            WHERE id = @userId
            """, new { userId, step }, tx);
        var codes = await ReplaceRecoveryCodesAsync(conn, tx, userId);
        await tx.CommitAsync();
        return (EnableResult.Ok, codes);
    }

    public async Task DisableAsync(long userId)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_enabled_at = NULL, totp_last_step = NULL WHERE id = @userId;
            DELETE FROM recovery_codes WHERE user_id = @userId;
            """, new { userId });
    }

    public async Task<string[]> NewRecoveryCodesAsync(long userId)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var codes = await ReplaceRecoveryCodesAsync(conn, tx, userId);
        await tx.CommitAsync();
        return codes;
    }

    public async Task<int> RecoveryCodesLeftAsync(long userId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<int>(
            "SELECT count(*)::int FROM recovery_codes WHERE user_id = @userId AND used_at IS NULL", new { userId });
    }

    /// <summary>
    /// An authenticator code (each time step accepted once) or an unused recovery code (then used up).
    /// </summary>
    public async Task<bool> CheckAsync(long userId, string code)
    {
        await using var conn = await db.OpenConnectionAsync();
        if (RecoveryCodes.LooksLikeOne(code))
        {
            return await conn.ExecuteAsync("""
                UPDATE recovery_codes SET used_at = now() WHERE user_id = @userId AND code_hash = @hash AND used_at IS NULL
                """, new { userId, hash = RecoveryCodes.Hash(code) }) == 1;
        }
        var row = await conn.QuerySingleOrDefaultAsync<(byte[]? Secret, long? LastStep)>(
            "SELECT totp_secret, totp_last_step FROM users WHERE id = @userId", new { userId });
        if (row.Secret is null) return false;
        if (Totp.Verify(box.Open(row.Secret, Aad(userId)), code, clock.GetUtcNow(), row.LastStep) is not { } step) return false;
        // Claim the step; a concurrent request with the same code loses here.
        return await conn.ExecuteAsync("""
            UPDATE users SET totp_last_step = @step WHERE id = @userId AND (totp_last_step IS NULL OR totp_last_step < @step)
            """, new { userId, step }) == 1;
    }

    private static async Task<string[]> ReplaceRecoveryCodesAsync(NpgsqlConnection conn, NpgsqlTransaction tx, long userId)
    {
        var codes = RecoveryCodes.Generate();
        await conn.ExecuteAsync("DELETE FROM recovery_codes WHERE user_id = @userId", new { userId }, tx);
        await conn.ExecuteAsync("""
            INSERT INTO recovery_codes (user_id, code_hash) SELECT @userId, unnest(@hashes)
            """, new { userId, hashes = codes.Select(RecoveryCodes.Hash).ToArray() }, tx);
        return codes;
    }
}

/// <summary>
/// The few minutes between a correct password and the second step: an HttpOnly cookie holding the
/// user id and an expiry, protected (encrypted and signed) with ASP.NET Data Protection.
/// </summary>
public sealed class TwoFactorTickets(IDataProtectionProvider protection, TimeProvider clock, IHostEnvironment env)
{
    private const string Cookie = "bytelog.2fa";
    private static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(5);
    private readonly IDataProtector _protector = protection.CreateProtector("Bytelog.TwoFactor.v1");

    public void Issue(HttpContext ctx, long userId)
    {
        var expires = clock.GetUtcNow().Add(Lifetime);
        var value = _protector.Protect(Encoding.UTF8.GetBytes($"{userId}:{expires.ToUnixTimeSeconds()}"));
        ctx.Response.Cookies.Append(Cookie, Convert.ToBase64String(value), new CookieOptions
        {
            HttpOnly = true,
            SameSite = SameSiteMode.Strict,
            Secure = !env.IsDevelopment() || ctx.Request.IsHttps,
            Path = "/api/auth",
            Expires = expires,
        });
    }

    public long? Read(HttpContext ctx)
    {
        if (!ctx.Request.Cookies.TryGetValue(Cookie, out var raw)) return null;
        try
        {
            var parts = Encoding.UTF8.GetString(_protector.Unprotect(Convert.FromBase64String(raw))).Split(':');
            return long.TryParse(parts[0], out var id) && long.TryParse(parts[1], out var exp)
                   && exp > clock.GetUtcNow().ToUnixTimeSeconds() ? id : null;
        }
        catch (Exception e) when (e is FormatException or System.Security.Cryptography.CryptographicException or IndexOutOfRangeException)
        {
            return null;
        }
    }

    public void Clear(HttpContext ctx) => ctx.Response.Cookies.Delete(Cookie, new CookieOptions { Path = "/api/auth" });
}
