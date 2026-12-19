using System.Security.Cryptography;
using System.Text.Json;
using Dapper;
using Fido2NetLib;
using Fido2NetLib.Objects;
using Npgsql;
using StackExchange.Redis;

namespace Bytelog.Api.Auth;

public sealed record PasskeyDto(long Id, string Name, DateTime CreatedAt, DateTime? LastUsedAt, bool BackedUp);

/// <summary>A WebAuthn ceremony in progress: the options to pass to the browser and the id to finish it with.</summary>
public sealed record PasskeyChallengeDto(string FlowId, JsonElement Options);

/// <summary>
/// Passkeys via fido2-net-lib. The relying party is the site's public address (Site URL setting, or the
/// request's own origin behind the trusted proxy). Challenges wait in Redis for five minutes and are
/// used once. Each passkey keeps its signature counter; a counter that goes backwards is rejected.
/// </summary>
public sealed class PasskeyService(NpgsqlDataSource db, IConnectionMultiplexer redis, Settings.SiteSettingsService settings)
{
    public const int MaxNameLength = 60;
    public const int MaxPerUser = 20;
    private static readonly TimeSpan ChallengeLifetime = TimeSpan.FromMinutes(5);
    private const string KeyPrefix = "bytelog:webauthn:";

    private sealed record Flow(string Kind, long? UserId, string OptionsJson);

    private async Task<(Fido2 Fido, string Name)> RelyingPartyAsync(HttpContext ctx)
    {
        var site = await settings.GetSiteAsync();
        var origin = site.SiteUrl is { } configured
            ? new Uri(configured).GetLeftPart(UriPartial.Authority)
            : $"{ctx.Request.Scheme}://{ctx.Request.Host}";
        var config = new Fido2Configuration
        {
            RPID = new Uri(origin).Host,
            RPName = site.Name,
            Origins = new HashSet<string> { origin },
            TimestampDriftTolerance = 300_000,
        };
        return (new Fido2(config, null!), site.Name);
    }

    public async Task<IReadOnlyList<PasskeyDto>> ListAsync(long userId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return (await conn.QueryAsync<PasskeyDto>("""
            SELECT id AS Id, name AS Name, created_at AS CreatedAt, last_used_at AS LastUsedAt, backed_up AS BackedUp
            FROM passkeys WHERE user_id = @userId ORDER BY created_at
            """, new { userId })).AsList();
    }

    public async Task<int> CountAsync(long userId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<int>("SELECT count(*)::int FROM passkeys WHERE user_id = @userId", new { userId });
    }

    // ---- registration ---------------------------------------------------------------------------

    public async Task<PasskeyChallengeDto?> BeginRegistrationAsync(HttpContext ctx, long userId, string username, string displayName)
    {
        await using var conn = await db.OpenConnectionAsync();
        if (await conn.ExecuteScalarAsync<int>("SELECT count(*)::int FROM passkeys WHERE user_id = @userId", new { userId }) >= MaxPerUser)
            return null;
        var handle = await conn.ExecuteScalarAsync<byte[]?>("SELECT webauthn_handle FROM users WHERE id = @userId", new { userId });
        if (handle is null)
        {
            handle = RandomNumberGenerator.GetBytes(32);
            await conn.ExecuteAsync("UPDATE users SET webauthn_handle = @handle WHERE id = @userId AND webauthn_handle IS NULL",
                new { handle, userId });
            handle = await conn.ExecuteScalarAsync<byte[]>("SELECT webauthn_handle FROM users WHERE id = @userId", new { userId });
        }
        var existing = (await conn.QueryAsync<byte[]>("SELECT credential_id FROM passkeys WHERE user_id = @userId", new { userId }))
            .Select(id => new PublicKeyCredentialDescriptor(id)).ToList();

        var (fido, _) = await RelyingPartyAsync(ctx);
        var options = fido.RequestNewCredential(new RequestNewCredentialParams
        {
            User = new Fido2User { Id = handle, Name = username, DisplayName = displayName },
            ExcludeCredentials = existing,
            AuthenticatorSelection = new AuthenticatorSelection
            {
                ResidentKey = ResidentKeyRequirement.Required,
                UserVerification = UserVerificationRequirement.Required,
            },
            AttestationPreference = AttestationConveyancePreference.None,
        });
        return await SaveFlowAsync(new Flow("register", userId, options.ToJson()));
    }

    public enum FinishResult { Ok, Expired, Invalid, Duplicate }

    public async Task<(FinishResult Result, PasskeyDto? Passkey)> FinishRegistrationAsync(
        HttpContext ctx, long userId, string flowId, AuthenticatorAttestationRawResponse response, string name)
    {
        var flow = await TakeFlowAsync(flowId);
        if (flow is not { Kind: "register" } || flow.UserId != userId) return (FinishResult.Expired, null);
        var (fido, _) = await RelyingPartyAsync(ctx);
        RegisteredPublicKeyCredential credential;
        try
        {
            credential = await fido.MakeNewCredentialAsync(new MakeNewCredentialParams
            {
                AttestationResponse = response,
                OriginalOptions = CredentialCreateOptions.FromJson(flow.OptionsJson),
                IsCredentialIdUniqueToUserCallback = async (p, _) =>
                {
                    await using var c = await db.OpenConnectionAsync();
                    return !await c.ExecuteScalarAsync<bool>("SELECT EXISTS (SELECT 1 FROM passkeys WHERE credential_id = @id)", new { id = p.CredentialId });
                },
            }, ctx.RequestAborted);
        }
        catch (Fido2VerificationException)
        {
            return (FinishResult.Invalid, null);
        }

        await using var conn = await db.OpenConnectionAsync();
        try
        {
            var dto = await conn.QuerySingleAsync<PasskeyDto>("""
                INSERT INTO passkeys (user_id, credential_id, public_key, sign_count, transports, aaguid, backed_up, name)
                VALUES (@userId, @id, @publicKey, @signCount, @transports, @aaguid, @backedUp, @name)
                RETURNING id AS Id, name AS Name, created_at AS CreatedAt, last_used_at AS LastUsedAt, backed_up AS BackedUp
                """, new
                {
                    userId, id = credential.Id, publicKey = credential.PublicKey, signCount = (long)credential.SignCount,
                    transports = credential.Transports?.Select(t => JsonNamingPolicy.CamelCase.ConvertName(t.ToString())).ToArray(),
                    aaguid = credential.AaGuid, backedUp = credential.IsBackedUp, name,
                });
            return (FinishResult.Ok, dto);
        }
        catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            return (FinishResult.Duplicate, null);
        }
    }

    public async Task<bool> RenameAsync(long userId, long id, string name)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteAsync("UPDATE passkeys SET name = @name WHERE id = @id AND user_id = @userId", new { name, id, userId }) == 1;
    }

    public async Task<bool> DeleteAsync(long userId, long id)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteAsync("DELETE FROM passkeys WHERE id = @id AND user_id = @userId", new { id, userId }) == 1;
    }

    public async Task DeleteAllAsync(long userId)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("DELETE FROM passkeys WHERE user_id = @userId", new { userId });
    }

    // ---- sign-in ------------------------------------------------------------------------------

    /// <summary>
    /// Without a user: any passkey for this site (the browser offers the discoverable ones), user
    /// verification required, since the passkey stands in for the password. With a user (second step
    /// after the password): only that user's passkeys.
    /// </summary>
    public async Task<PasskeyChallengeDto?> BeginSignInAsync(HttpContext ctx, long? userId)
    {
        List<PublicKeyCredentialDescriptor> allowed = [];
        if (userId is { } uid)
        {
            await using var conn = await db.OpenConnectionAsync();
            allowed = (await conn.QueryAsync<byte[]>("SELECT credential_id FROM passkeys WHERE user_id = @uid", new { uid }))
                .Select(id => new PublicKeyCredentialDescriptor(id)).ToList();
            if (allowed.Count == 0) return null;
        }
        var (fido, _) = await RelyingPartyAsync(ctx);
        var options = fido.GetAssertionOptions(new GetAssertionOptionsParams
        {
            AllowedCredentials = allowed,
            UserVerification = userId is null ? UserVerificationRequirement.Required : UserVerificationRequirement.Preferred,
        });
        return await SaveFlowAsync(new Flow(userId is null ? "signin" : "second", userId, options.ToJson()));
    }

    /// <summary>The user the passkey belongs to when the assertion checks out; null otherwise.</summary>
    public async Task<long?> FinishSignInAsync(HttpContext ctx, string flowId, AuthenticatorAssertionRawResponse response, long? expectedUserId)
    {
        var flow = await TakeFlowAsync(flowId);
        if (flow is null || flow.Kind != (expectedUserId is null ? "signin" : "second") || flow.UserId != expectedUserId) return null;

        await using var conn = await db.OpenConnectionAsync();
        var stored = await conn.QuerySingleOrDefaultAsync<(long Id, long UserId, byte[] PublicKey, long SignCount, byte[]? Handle)>("""
            SELECT p.id, p.user_id, p.public_key, p.sign_count, u.webauthn_handle
            FROM passkeys p JOIN users u ON u.id = p.user_id
            WHERE p.credential_id = @rawId
            """, new { rawId = response.RawId });
        if (stored == default || (expectedUserId is { } e && stored.UserId != e)) return null;

        var (fido, _) = await RelyingPartyAsync(ctx);
        VerifyAssertionResult result;
        try
        {
            result = await fido.MakeAssertionAsync(new MakeAssertionParams
            {
                AssertionResponse = response,
                OriginalOptions = AssertionOptions.FromJson(flow.OptionsJson),
                StoredPublicKey = stored.PublicKey,
                StoredSignatureCounter = (uint)stored.SignCount,
                IsUserHandleOwnerOfCredentialIdCallback = (p, _) =>
                    Task.FromResult(stored.Handle is not null && p.UserHandle.AsSpan().SequenceEqual(stored.Handle)),
            }, ctx.RequestAborted);
        }
        catch (Fido2VerificationException)
        {
            return null;
        }

        await conn.ExecuteAsync("""
            UPDATE passkeys SET sign_count = @signCount, backed_up = @backedUp, last_used_at = now() WHERE id = @id
            """, new { signCount = (long)result.SignCount, backedUp = result.IsBackedUp, id = stored.Id });
        return stored.UserId;
    }

    // ---- challenges ------------------------------------------------------------------------------

    private async Task<PasskeyChallengeDto> SaveFlowAsync(Flow flow)
    {
        var id = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
        await redis.GetDatabase().StringSetAsync(KeyPrefix + id, JsonSerializer.Serialize(flow), ChallengeLifetime);
        return new PasskeyChallengeDto(id, JsonDocument.Parse(flow.OptionsJson).RootElement.Clone());
    }

    /// <summary>Reads and deletes: a challenge is good for one answer.</summary>
    private async Task<Flow?> TakeFlowAsync(string flowId)
    {
        if (flowId.Length != 32 || !flowId.All(char.IsAsciiHexDigitLower)) return null;
        var value = await redis.GetDatabase().StringGetDeleteAsync(KeyPrefix + flowId);
        return value.HasValue ? JsonSerializer.Deserialize<Flow>(value.ToString()) : null;
    }
}
