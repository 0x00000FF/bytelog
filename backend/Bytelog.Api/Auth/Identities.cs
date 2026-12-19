using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using Dapper;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.WebUtilities;
using Npgsql;

namespace Bytelog.Api.Auth;

/// <summary>An external identity linked to an account (GET /api/me/identities).</summary>
public sealed record IdentityDto(long Id, string Provider, string? Email, string? DisplayName, DateTime LinkedAt, DateTime? LastUsedAt);

/// <summary>A link round trip under way: who started it, from which session, with which provider.</summary>
public sealed record SsoLink(string Provider, long UserId, Guid SessionId)
{
    /// <summary>Whether this browser's session is the one that asked, for this provider.</summary>
    public bool StartedBy(string provider, long? userId, Guid? sessionId) =>
        Provider == provider && UserId == userId && SessionId == sessionId;
}

/// <summary>
/// What a provider round trip is for, kept in the authentication properties. Those travel protected
/// (encrypted and signed) in the state parameter and the External cookie, so nobody can forge them.
/// </summary>
public static class SsoIntent
{
    private const string Intent = ".bytelog.intent";
    private const string User = ".bytelog.uid";
    private const string Session = ".bytelog.sid";
    private const string Provider = ".bytelog.provider";

    public static void SetLink(AuthenticationProperties props, SsoLink link)
    {
        props.Items[Intent] = "link";
        props.Items[Provider] = link.Provider;
        props.Items[User] = link.UserId.ToString(System.Globalization.CultureInfo.InvariantCulture);
        props.Items[Session] = link.SessionId.ToString();
    }

    /// <summary>The link the round trip was started for; null for a sign-in.</summary>
    public static SsoLink? ReadLink(AuthenticationProperties? props)
    {
        if (props is null || !props.Items.TryGetValue(Intent, out var intent) || intent != "link") return null;
        return props.Items.TryGetValue(Provider, out var provider) && provider is { Length: > 0 }
               && props.Items.TryGetValue(User, out var u) && long.TryParse(u, System.Globalization.CultureInfo.InvariantCulture, out var uid)
               && props.Items.TryGetValue(Session, out var sv) && Guid.TryParse(sv, out var sid)
            ? new SsoLink(provider, uid, sid)
            : null;
    }
}

public static class IdentityRules
{
    /// <summary>Removing one way in is fine while another is left: a password, a passkey or another identity.</summary>
    public static bool CanRemove(bool hasPassword, int passkeys, int identities) => hasPassword || passkeys > 0 || identities > 0;
}

/// <param name="ClientSecret">Empty keeps the stored secret.</param>
public sealed record OidcSettingsInput(string? DisplayName, string? Issuer, string? ClientId, string? ClientSecret, string? Scopes);

/// <summary>The generic OpenID Connect provider's settings, checked before they are stored.</summary>
public static partial class OidcRules
{
    public const int MaxDisplayName = 40;
    public const int MaxIssuer = 500;
    public const int MaxCredential = 1000;
    public const string DefaultScopes = "openid profile email";

    /// <summary>The identity's key: the subject is only unique within its issuer.</summary>
    public static string SubjectKey(string issuer, string subject) => $"{issuer}#{subject}";

    public static IEnumerable<string> Scopes(string? scopes) =>
        (string.IsNullOrWhiteSpace(scopes) ? DefaultScopes : scopes).Split(' ', StringSplitOptions.RemoveEmptyEntries);

    public static bool IsLoopbackHttp(string? url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var u) && u.Scheme == Uri.UriSchemeHttp
        && (u.IsLoopback || (IPAddress.TryParse(u.Host.Trim('[', ']'), out var ip) && IPAddress.IsLoopback(ip)));

    /// <summary>An absolute https URL without credentials, query or fragment; http only for loopback in development.</summary>
    public static bool ValidIssuer(string issuer, bool allowLoopbackHttp) =>
        issuer.Length <= MaxIssuer && Uri.TryCreate(issuer, UriKind.Absolute, out var u)
        && (u.Scheme == Uri.UriSchemeHttps || (allowLoopbackHttp && IsLoopbackHttp(issuer)))
        && u.Host.Length > 0 && u.UserInfo.Length == 0 && u.Query.Length == 0 && u.Fragment.Length == 0
        && !issuer.Any(char.IsWhiteSpace);

    /// <summary>Space-separated scope tokens (RFC 6749 §3.3) including openid, or null when they aren't.</summary>
    public static string? NormalizeScopes(string? scopes)
    {
        if (string.IsNullOrWhiteSpace(scopes)) return DefaultScopes;
        var tokens = scopes.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).Distinct(StringComparer.Ordinal).ToArray();
        return tokens.Length <= 20 && tokens.Contains("openid") && tokens.All(t => ScopeToken().IsMatch(t)) ? string.Join(' ', tokens) : null;
    }

    public sealed record Valid(string DisplayName, string Issuer, string ClientId, string? ClientSecret, string Scopes);

    /// <param name="configured">A secret is already stored, so an empty one keeps it.</param>
    public static (Dictionary<string, string[]> Errors, Valid? Value) Validate(OidcSettingsInput input, bool configured, bool allowLoopbackHttp)
    {
        var errors = new Dictionary<string, string[]>();
        var name = Text.PlainText.Normalize(input.DisplayName, singleLine: true);
        var issuer = input.Issuer?.Trim() ?? "";
        var clientId = input.ClientId?.Trim() ?? "";
        var secret = string.IsNullOrWhiteSpace(input.ClientSecret) ? null : input.ClientSecret.Trim();
        var scopes = NormalizeScopes(input.Scopes);
        if (name.Length == 0 || Text.PlainText.Length(name) > MaxDisplayName) errors["displayName"] = [$"oidc.display_name|{MaxDisplayName}"];
        if (!ValidIssuer(issuer, allowLoopbackHttp)) errors["issuer"] = ["oidc.issuer"];
        if (clientId.Length is 0 or > MaxCredential || clientId.Any(char.IsWhiteSpace)) errors["clientId"] = ["sns.client_id"];
        if (secret is { Length: > MaxCredential } || secret?.Any(char.IsWhiteSpace) == true) errors["clientSecret"] = ["sns.client_secret"];
        else if (secret is null && !configured) errors["clientSecret"] = ["sns.client_secret_required"];
        if (scopes is null) errors["scopes"] = ["oidc.scopes"];
        return errors.Count > 0 ? (errors, null) : (errors, new Valid(name, issuer, clientId, secret, scopes!));
    }

    [GeneratedRegex(@"^[\x21\x23-\x5B\x5D-\x7E]{1,100}$")]
    private static partial Regex ScopeToken();
}

/// <summary>
/// The minutes between confirming the password and leaving for the provider to link an identity: a
/// short-lived token naming the user, the session and the provider, protected with Data Protection.
/// </summary>
public sealed class LinkTickets(IDataProtectionProvider protection)
{
    public static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(5);
    private readonly ITimeLimitedDataProtector _protector = protection.CreateProtector("Bytelog.SsoLink.v1").ToTimeLimitedDataProtector();

    public string Issue(SsoLink link) => WebEncoders.Base64UrlEncode(_protector.Protect(
        Encoding.UTF8.GetBytes($"{link.UserId}:{link.SessionId}:{link.Provider}"), Lifetime));

    public SsoLink? Read(string? ticket)
    {
        if (string.IsNullOrEmpty(ticket) || ticket.Length > 2000) return null;
        try
        {
            var parts = Encoding.UTF8.GetString(_protector.Unprotect(WebEncoders.Base64UrlDecode(ticket), out _))
                .Split(':', 3);
            return parts.Length == 3 && long.TryParse(parts[0], out var uid) && Guid.TryParse(parts[1], out var sid)
                ? new SsoLink(parts[2], uid, sid)
                : null;
        }
        catch (Exception e) when (e is FormatException or System.Security.Cryptography.CryptographicException)
        {
            return null;
        }
    }
}

/// <summary>Linked identities: lookup at sign-in, linking, unlinking with the last-way-in rule.</summary>
public sealed class IdentityRepository(NpgsqlDataSource db)
{
    public sealed record Found(long Id, long UserId);

    public enum LinkResult { Linked, AlreadyLinked, Taken, ProviderLinked }

    public enum UnlinkResult { Unlinked, NotFound, LastMethod }

    public async Task<IReadOnlyList<IdentityDto>> ListAsync(long userId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return (await conn.QueryAsync<IdentityDto>("""
            SELECT id AS Id, provider AS Provider, email AS Email, display_name AS DisplayName, linked_at AS LinkedAt, last_used_at AS LastUsedAt
            FROM user_identities WHERE user_id = @userId ORDER BY linked_at, id
            """, new { userId })).AsList();
    }

    public async Task<Found?> FindAsync(string provider, string providerKey)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<Found>(
            "SELECT id AS Id, user_id AS UserId FROM user_identities WHERE provider = @provider AND provider_key = @providerKey",
            new { provider, providerKey });
    }

    /// <summary>
    /// A sign-in through the identity: notes the time and what the provider says now. An account that
    /// came from this provider also takes its current picture (and an address when it has none).
    /// </summary>
    public async Task TouchAsync(long id, string? email, string? name, string? avatarUrl)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            UPDATE user_identities SET last_used_at = now(), email = coalesce(@email, email), display_name = coalesce(@name, display_name)
            WHERE id = @id;
            UPDATE users u SET external_avatar_url = @avatarUrl, email = coalesce(@email, u.email)
            FROM user_identities i
            WHERE i.id = @id AND u.id = i.user_id AND u.kind = 'external' AND u.provider = i.provider;
            """, new { id, email, name, avatarUrl });
    }

    /// <summary>Links the identity to the user, never to a second account and at most one per provider.</summary>
    public async Task<LinkResult> LinkAsync(long userId, string provider, string providerKey, string? email, string? name)
    {
        await using var conn = await db.OpenConnectionAsync();
        var id = await conn.ExecuteScalarAsync<long?>("""
            INSERT INTO user_identities (user_id, provider, provider_key, email, display_name)
            VALUES (@userId, @provider, @providerKey, @email, @name)
            ON CONFLICT DO NOTHING
            RETURNING id
            """, new { userId, provider, providerKey, email, name });
        if (id is not null) return LinkResult.Linked;
        var owner = await conn.ExecuteScalarAsync<long?>(
            "SELECT user_id FROM user_identities WHERE provider = @provider AND provider_key = @providerKey", new { provider, providerKey });
        return owner == userId ? LinkResult.AlreadyLinked : owner is not null ? LinkResult.Taken : LinkResult.ProviderLinked;
    }

    public async Task<bool> HasProviderAsync(long userId, string provider)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<bool>(
            "SELECT EXISTS (SELECT 1 FROM user_identities WHERE user_id = @userId AND provider = @provider)", new { userId, provider });
    }

    /// <summary>The ways into the account: a password, passkeys, linked identities.</summary>
    public async Task<(bool HasPassword, int Passkeys, int Identities)> WaysInAsync(long userId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await WaysInAsync(conn, null, userId);
    }

    /// <param name="enforceWayIn">Refuse when it would leave no way to sign in (the user's own request; admins skip it).</param>
    public async Task<UnlinkResult> UnlinkAsync(long userId, long id, bool enforceWayIn)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        // Serializes removals for the account, so two at once can't both pass the check.
        await conn.ExecuteAsync("SELECT 1 FROM users WHERE id = @userId FOR UPDATE", new { userId }, tx);
        if (!await conn.ExecuteScalarAsync<bool>(
                "SELECT EXISTS (SELECT 1 FROM user_identities WHERE id = @id AND user_id = @userId)", new { id, userId }, tx))
            return UnlinkResult.NotFound;
        if (enforceWayIn)
        {
            var (hasPassword, passkeys, identities) = await WaysInAsync(conn, tx, userId);
            if (!IdentityRules.CanRemove(hasPassword, passkeys, identities - 1)) return UnlinkResult.LastMethod;
        }
        await conn.ExecuteAsync("DELETE FROM user_identities WHERE id = @id AND user_id = @userId", new { id, userId }, tx);
        await tx.CommitAsync();
        return UnlinkResult.Unlinked;
    }

    private static async Task<(bool, int, int)> WaysInAsync(NpgsqlConnection conn, NpgsqlTransaction? tx, long userId) =>
        await conn.QuerySingleAsync<(bool, int, int)>("""
            SELECT coalesce((SELECT kind = 'local' AND password_hash IS NOT NULL FROM users WHERE id = @userId), false),
                   (SELECT count(*)::int FROM passkeys WHERE user_id = @userId),
                   (SELECT count(*)::int FROM user_identities WHERE user_id = @userId)
            """, new { userId }, tx);
}
