using System.Text.Json;
using Bytelog.Api.Security;
using Dapper;
using MailKit.Net.Smtp;
using MailKit.Security;
using MimeKit;
using Npgsql;

namespace Bytelog.Api.Mail;

/// <summary>SMTP server for outgoing mail, set on the admin page. The password is sealed (SecretBox).</summary>
public sealed record MailSettings(
    string Host, int Port, string Security, string? Username, string? PasswordSealed, string FromAddress, string? FromName)
{
    public const string None = "none";
    public const string StartTls = "starttls";
    public const string Tls = "tls";
    public static readonly string[] SecurityModes = [None, StartTls, Tls];
}

/// <summary>What the admin page shows: everything but the password, which is only "set" or not.</summary>
public sealed record MailSettingsDto(
    bool Configured, string? Host, int Port, string Security, string? Username, bool PasswordSet, string? FromAddress, string? FromName);

public sealed class MailNotConfiguredException() : Exception("SMTP is not configured.");

/// <summary>Sends mail through the configured SMTP server.</summary>
public sealed class Mailer(NpgsqlDataSource db, SecretBox box, ILogger<Mailer> log)
{
    private const string Key = "mail";
    private const string Aad = "bytelog:smtp";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public async Task<MailSettings?> GetAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        var json = await conn.ExecuteScalarAsync<string?>("SELECT value::text FROM site_settings WHERE key = @Key", new { Key });
        return json is null ? null : JsonSerializer.Deserialize<MailSettings>(json, Json);
    }

    public static MailSettingsDto ToDto(MailSettings? s) => s is null
        ? new MailSettingsDto(false, null, 587, MailSettings.StartTls, null, false, null, null)
        : new MailSettingsDto(true, s.Host, s.Port, s.Security, s.Username, s.PasswordSealed is not null, s.FromAddress, s.FromName);

    /// <param name="password">null keeps the stored password; "" removes it.</param>
    public async Task<MailSettings> SetAsync(string host, int port, string security, string? username, string? password, string from, string? fromName)
    {
        var current = await GetAsync();
        var sealedPw = password is null ? current?.PasswordSealed
            : password.Length == 0 ? null
            : Convert.ToBase64String(box.Seal(System.Text.Encoding.UTF8.GetBytes(password), Aad));
        var value = new MailSettings(host, port, security, username, sealedPw, from, fromName);
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            INSERT INTO site_settings (key, value) VALUES (@Key, @json::jsonb)
            ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
            """, new { Key, json = JsonSerializer.Serialize(value, Json) });
        return value;
    }

    public async Task SendAsync(string to, string subject, string text, string html, CancellationToken ct = default)
    {
        var s = await GetAsync() ?? throw new MailNotConfiguredException();
        var message = new MimeMessage();
        message.From.Add(new MailboxAddress(s.FromName ?? "", s.FromAddress));
        message.To.Add(MailboxAddress.Parse(to));
        message.Subject = subject;
        message.Body = new BodyBuilder { TextBody = text, HtmlBody = html }.ToMessageBody();

        using var client = new SmtpClient { Timeout = 15_000 };
        var mode = s.Security switch
        {
            MailSettings.Tls => SecureSocketOptions.SslOnConnect,
            MailSettings.StartTls => SecureSocketOptions.StartTls,
            _ => SecureSocketOptions.None,
        };
        await client.ConnectAsync(s.Host, s.Port, mode, ct);
        if (!string.IsNullOrEmpty(s.Username))
        {
            var pw = s.PasswordSealed is null ? "" : System.Text.Encoding.UTF8.GetString(box.Open(Convert.FromBase64String(s.PasswordSealed), Aad));
            await client.AuthenticateAsync(s.Username, pw, ct);
        }
        await client.SendAsync(message, ct);
        await client.DisconnectAsync(true, ct);
        log.LogInformation("Sent mail \"{Subject}\"", subject);
    }
}
