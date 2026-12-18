using System.Security.Claims;
using Bytelog.Api.Auth;
using Bytelog.Api.Data;
using Bytelog.Api.Entries;
using Bytelog.Api.Files;
using Bytelog.Api.Text;
using Dapper;
using Microsoft.AspNetCore.Http.HttpResults;
using Npgsql;

namespace Bytelog.Api.Users;

public sealed record ProfileDto(string Username, string Name, string? DisplayName, string? Bio, string? AvatarUrl, DateTime JoinedAt);

/// <param name="AvatarFileId">An image the user uploaded through /api/files; null removes the picture.</param>
public sealed record ProfileInput(string? DisplayName, string? Bio, Guid? AvatarFileId);

public sealed class ProfileRow
{
    public long Id { get; init; }
    public string Username { get; init; } = "";
    public string? DisplayName { get; init; }
    public string? Bio { get; init; }
    public Guid? AvatarFileId { get; init; }
    public DateTime CreatedAt { get; init; }
    public string Kind { get; init; } = "local";
    public string? Provider { get; init; }
    public string? ExternalAvatarUrl { get; init; }
}

public sealed class ProfileRepository(NpgsqlDataSource db)
{
    public async Task<ProfileRow?> GetAsync(string username)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<ProfileRow>(
            "SELECT id, username, display_name, bio, avatar_file_id, created_at, kind, provider, external_avatar_url FROM users WHERE lower(username) = lower(@username)",
            new { username });
    }

    public async Task<ProfileRow?> GetAsync(long id)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.QuerySingleOrDefaultAsync<ProfileRow>(
            "SELECT id, username, display_name, bio, avatar_file_id, created_at, kind, provider, external_avatar_url FROM users WHERE id = @id", new { id });
    }

    public async Task UpdateAsync(long id, string? displayName, string? bio, Guid? avatarFileId)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync(
            "UPDATE users SET display_name = @displayName, bio = @bio, avatar_file_id = @avatarFileId WHERE id = @id",
            new { id, displayName, bio, avatarFileId });
    }

    /// <summary>True when the file is someone's profile picture, which makes it public.</summary>
    public async Task<bool> IsAvatarAsync(Guid fileId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<bool>(
            "SELECT EXISTS (SELECT 1 FROM users WHERE avatar_file_id = @fileId)", new { fileId });
    }
}

public static class ProfileEndpoints
{
    public const int MaxDisplayNameLength = 40;
    public const int MaxBioLength = 500;
    public const long MaxAvatarBytes = 2 * 1024 * 1024;

    public static void MapProfileEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/users/{username}", Get).WithTags("Profiles");
        app.MapGet("/api/me/profile", Mine).WithTags("Profiles").RequireAuthorization();
        app.MapPut("/api/me/profile", Update).WithTags("Profiles").RequireAuthorization();
    }

    private static ProfileDto ToDto(ProfileRow p)
    {
        var a = AuthorDto.Of(p.Username, p.DisplayName, p.AvatarFileId, p.Kind, p.Provider, p.ExternalAvatarUrl);
        return new(p.Username, a.Name, p.DisplayName, p.Bio, a.AvatarUrl, p.CreatedAt);
    }

    /// <summary>Guests have no profile page.</summary>
    private static async Task<Results<Ok<ProfileDto>, NotFound>> Get(string username, ProfileRepository repo) =>
        await repo.GetAsync(username) is { Kind: not "guest" } p ? TypedResults.Ok(ToDto(p)) : TypedResults.NotFound();

    private static async Task<Ok<ProfileDto>> Mine(ProfileRepository repo, ClaimsPrincipal user) =>
        TypedResults.Ok(ToDto((await repo.GetAsync(user.Id()!.Value))!));

    private static async Task<Results<Ok<ProfileDto>, ValidationProblem>> Update(
        ProfileInput input, ProfileRepository repo, FileRepository files, ClaimsPrincipal user)
    {
        var userId = user.Id()!.Value;
        var errors = new Dictionary<string, string[]>();

        var name = PlainText.Normalize(input.DisplayName, singleLine: true);
        if (PlainText.Length(name) > MaxDisplayNameLength) errors["displayName"] = [$"At most {MaxDisplayNameLength} characters."];
        var bio = PlainText.Normalize(input.Bio);
        if (PlainText.Length(bio) > MaxBioLength) errors["bio"] = [$"At most {MaxBioLength} characters."];

        if (input.AvatarFileId is { } fid)
        {
            var f = await files.GetAsync(fid);
            if (f is null || f.UploaderId != userId || f.Encrypted || !ContentSniffer.IsInlineSafe(f.ContentType))
                errors["avatarFileId"] = ["The profile picture must be a PNG, JPEG, GIF or WebP image you uploaded."];
            else if (f.SizeBytes > MaxAvatarBytes)
                errors["avatarFileId"] = [$"The profile picture may be at most {MaxAvatarBytes / 1024 / 1024} MiB."];
        }
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);

        await repo.UpdateAsync(userId, name.Length == 0 ? null : name, bio.Length == 0 ? null : bio, input.AvatarFileId);
        return TypedResults.Ok(ToDto((await repo.GetAsync(userId))!));
    }
}
