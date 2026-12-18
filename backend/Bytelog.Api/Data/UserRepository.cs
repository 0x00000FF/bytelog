using Dapper;
using Npgsql;

namespace Bytelog.Api.Data;

public sealed class UserRow
{
    public long Id { get; init; }
    public string Username { get; init; } = "";
    public string PasswordHash { get; init; } = "";
    public bool IsAdmin { get; init; }
    public DateTime CreatedAt { get; init; }
}

public sealed class UserRepository(NpgsqlDataSource db)
{
    private const string Columns = "id, username, password_hash, is_admin, created_at";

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

    public async Task UpdatePasswordHashAsync(long id, string passwordHash)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("UPDATE users SET password_hash = @passwordHash WHERE id = @id", new { id, passwordHash });
    }
}

public enum CreateUserStatus { Created, UsernameTaken, RegistrationClosed }

public sealed record CreateUserResult(CreateUserStatus Status, UserRow? User);
