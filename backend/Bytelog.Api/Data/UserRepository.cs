using Dapper;
using Npgsql;

namespace Bytelog.Api.Data;

public sealed class UserRow
{
    public long Id { get; init; }
    public string Username { get; init; } = "";
    /// <summary>Null unless Kind is "local".</summary>
    public string? PasswordHash { get; init; }
    public string Kind { get; init; } = "local";
    public string? Provider { get; init; }
    public bool IsAdmin { get; init; }
    public DateTime CreatedAt { get; init; }
    public bool Suspended { get; init; }
    public bool TwoFactor { get; init; }
}

public sealed class UserRepository(NpgsqlDataSource db)
{
    private const string Columns = "id, username, password_hash, kind, provider, is_admin, created_at, " +
                                   "suspended_at IS NOT NULL AS suspended, totp_enabled_at IS NOT NULL AS two_factor";

    public async Task<UserRow?> FindByUsernameAsync(string username)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<UserRow>(
            $"SELECT {Columns} FROM users WHERE lower(username) = lower(@username)", new { username });
    }

    public async Task<UserRow?> FindByIdAsync(long id)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<UserRow>(
            $"SELECT {Columns} FROM users WHERE id = @id", new { id });
    }

    public async Task<bool> AnyAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<bool>("SELECT EXISTS (SELECT 1 FROM users)");
    }

    /// <summary>
    /// Creates a user. The very first user becomes the admin; after that, creation is refused
    /// unless <paramref name="allowNonFirst"/> is set. Serialized with a transaction-scoped
    /// advisory lock so two simultaneous sign-ups cannot both become admin.
    /// </summary>
    public async Task<CreateUserResult> CreateAsync(string username, string passwordHash, bool allowNonFirst)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await conn.ExecuteAsync("SELECT pg_advisory_xact_lock(hashtext('bytelog:users:create'))", transaction: tx);

        var isFirst = !await conn.ExecuteScalarAsync<bool>("SELECT EXISTS (SELECT 1 FROM users)", transaction: tx);
        if (!isFirst && !allowNonFirst) return new CreateUserResult(CreateUserStatus.RegistrationClosed, null);

        var taken = await conn.ExecuteScalarAsync<bool>(
            "SELECT EXISTS (SELECT 1 FROM users WHERE lower(username) = lower(@username))", new { username }, tx);
        if (taken) return new CreateUserResult(CreateUserStatus.UsernameTaken, null);

        var user = await conn.QuerySingleAsync<UserRow>($"""
            INSERT INTO users (username, password_hash, is_admin)
            VALUES (@username, @passwordHash, @isFirst)
            RETURNING {Columns}
            """, new { username, passwordHash, isFirst }, tx);
        await tx.CommitAsync();
        return new CreateUserResult(CreateUserStatus.Created, user);
    }

    /// <summary>
    /// The account for an SNS identity, created on first sign-in. The provider's name and picture seed
    /// the profile; afterwards only the picture URL follows the provider (the name is the user's).
    /// </summary>
    public async Task<UserRow> FindOrCreateExternalAsync(string provider, string providerKey, string? name, string? email, string? avatarUrl)
    {
        await using var conn = await db.OpenConnectionAsync();
        var existing = await conn.QuerySingleOrDefaultAsync<UserRow>($"""
            UPDATE users SET external_avatar_url = @avatarUrl, email = coalesce(@email, email)
            WHERE kind = 'external' AND provider = @provider AND provider_key = @providerKey
            RETURNING {Columns}
            """, new { provider, providerKey, avatarUrl, email });
        if (existing is not null) return existing;

        for (var attempt = 0; ; attempt++)
        {
            var username = $"{provider}_{RandomSuffix()}";
            try
            {
                return await conn.QuerySingleAsync<UserRow>($"""
                    INSERT INTO users (username, kind, provider, provider_key, display_name, email, external_avatar_url)
                    VALUES (@username, 'external', @provider, @providerKey, @name, @email, @avatarUrl)
                    ON CONFLICT (provider, provider_key) WHERE kind = 'external'
                    DO UPDATE SET external_avatar_url = excluded.external_avatar_url
                    RETURNING {Columns}
                    """, new { username, provider, providerKey, name, email, avatarUrl });
            }
            catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UniqueViolation && attempt < 3)
            {
                // username collision: try another suffix
            }
        }
    }

    /// <summary>A non-member commenter: one row per comment, never able to sign in.</summary>
    public async Task<long> CreateGuestAsync(string name, string email)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<long>("""
            INSERT INTO users (username, kind, display_name, email) VALUES (@username, 'guest', @name, @email) RETURNING id
            """, new { username = $"guest_{RandomSuffix(12)}", name, email });
    }

    private static string RandomSuffix(int length = 8) =>
        System.Security.Cryptography.RandomNumberGenerator.GetString("abcdefghijklmnopqrstuvwxyz0123456789", length);

    public async Task UpdatePasswordHashAsync(long id, string passwordHash)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("UPDATE users SET password_hash = @passwordHash WHERE id = @id", new { id, passwordHash });
    }

    /// <summary>A new password chosen by the user or set by an admin (rehashing on login is not a change).</summary>
    public async Task ChangePasswordAsync(long id, string passwordHash)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync(
            "UPDATE users SET password_hash = @passwordHash, password_changed_at = now() WHERE id = @id AND kind = 'local'",
            new { id, passwordHash });
    }
}

public enum CreateUserStatus { Created, UsernameTaken, RegistrationClosed }

public sealed record CreateUserResult(CreateUserStatus Status, UserRow? User);
