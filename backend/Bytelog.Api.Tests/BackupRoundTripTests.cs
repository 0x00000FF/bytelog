using Bytelog.Api.Data;
using Bytelog.Api.Files;
using Bytelog.Api.Maintenance;
using Bytelog.Api.Security;
using Dapper;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Bytelog.Api.Tests;

/// <summary>
/// A backup from a real database restored into another one, through the same writer and restorer the
/// app uses. Needs a PostgreSQL role that may create databases, given as BYTELOG_TEST_PG (e.g.
/// "Host=localhost;Username=bytelog;Password=bytelog;Database=postgres"); without it these tests
/// have nothing to run against and return at once.
/// </summary>
public class BackupRoundTripTests
{
    private static readonly string? Server = Environment.GetEnvironmentVariable("BYTELOG_TEST_PG");

    private sealed class Env(string root) : IWebHostEnvironment
    {
        public string WebRootPath { get; set; } = root;
        public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
        public string ApplicationName { get; set; } = "Bytelog.Api";
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
        public string ContentRootPath { get; set; } = root;
        public string EnvironmentName { get; set; } = "Development";
    }

    private sealed class Site : IAsyncDisposable
    {
        public required string Db { get; init; }
        public required string ConnectionString { get; init; }
        public required string Root { get; init; }

        public async ValueTask DisposeAsync()
        {
            NpgsqlConnection.ClearAllPools();
            await using var conn = new NpgsqlConnection(Server);
            await conn.ExecuteAsync($"DROP DATABASE IF EXISTS \"{Db}\" WITH (FORCE)");
            if (Directory.Exists(Root)) Directory.Delete(Root, recursive: true);
        }
    }

    private static async Task<Site> NewSiteAsync()
    {
        var db = "bytelog_test_" + Guid.NewGuid().ToString("N")[..10];
        await using (var conn = new NpgsqlConnection(Server)) await conn.ExecuteAsync($"CREATE DATABASE \"{db}\"");
        var cs = new NpgsqlConnectionStringBuilder(Server) { Database = db }.ConnectionString;
        return new Site { Db = db, ConnectionString = cs, Root = Directory.CreateTempSubdirectory("bytelog-rt-").FullName };
    }

    private static IConfiguration Config(Site s) => new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
    {
        ["Files:Path"] = Path.Combine(s.Root, "files"),
        ["SiteIcon:Path"] = Path.Combine(s.Root, "site-icon"),
        ["Secrets:KeyPath"] = Path.Combine(s.Root, "secret.key"),
    }).Build();

    private static RestoreTarget Target(Site s) => new(s.ConnectionString, Path.Combine(s.Root, "files"), Path.Combine(s.Root, "site-icon"),
        Path.Combine(s.Root, "secret.key"), s.Root);

    /// <summary>A small site: the schema, an admin, a post, an upload on disk, a sealed OAuth secret.</summary>
    private static async Task<(BackupWriter Writer, Guid FileId, byte[] FileBytes)> SeedAsync(Site s)
    {
        await using var ds = NpgsqlDataSource.Create(s.ConnectionString);
        await new DatabaseMigrator(ds, NullLogger<DatabaseMigrator>.Instance).MigrateAsync();
        var env = new Env(s.Root);
        var config = Config(s);
        var box = SecretBox.FromConfiguration(config, env);
        var storage = new FileStorage(Options.Create(new FileStorageOptions { Path = Path.Combine(s.Root, "files") }), env);
        var fileId = Guid.NewGuid();
        var bytes = new byte[300_000];
        Random.Shared.NextBytes(bytes);
        var stored = await storage.SaveAsync(fileId, new MemoryStream(bytes), default);
        await using var conn = await ds.OpenConnectionAsync();
        var uid = await conn.ExecuteScalarAsync<long>("INSERT INTO users (username, password_hash, is_admin) VALUES ('owner', 'x', true) RETURNING id");
        await conn.ExecuteAsync("INSERT INTO entries (public_id, author_id, title, body) VALUES ('AbCdEfGhIjKl', @uid, '제목', '본문')", new { uid });
        await conn.ExecuteAsync("INSERT INTO files (id, uploader_id, file_name, content_type, size_bytes, sha256) VALUES (@fileId, @uid, 'a.bin', 'application/octet-stream', @size, @sha)",
            new { fileId, uid, size = stored.Size, sha = stored.Sha256 });
        await conn.ExecuteAsync("INSERT INTO site_settings (key, value) VALUES ('site', '{\"name\":\"원래 사이트\"}'::jsonb)");
        await conn.ExecuteAsync("INSERT INTO oauth_credentials (provider, sealed) VALUES ('github', @value)",
            new { value = box.Seal("s3cret"u8, "test:github") });
        var writer = new BackupWriter(NpgsqlDataSource.Create(s.ConnectionString), storage, box, config, env, NullLogger<BackupWriter>.Instance);
        return (writer, fileId, bytes);
    }

    private static async Task<byte[]> BackupAsync(BackupWriter writer, string password, bool encrypt)
    {
        var ms = new MemoryStream();
        await writer.WriteAsync(ms, BackupFormat.NewKeys(password), encrypt, thumbnails: true, null, default);
        return ms.ToArray();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_site_comes_back_whole(bool encrypt)
    {
        if (Server is null) return;
        await using var from = await NewSiteAsync();
        await using var to = await NewSiteAsync();
        var (writer, fileId, bytes) = await SeedAsync(from);
        var backup = await BackupAsync(writer, "backup password", encrypt);

        var result = await new BackupRestorer(NullLogger<BackupRestorer>.Instance)
            .RestoreAsync(new MemoryStream(backup), "backup password", Target(to), Http.RequestMeta.None, null, default);
        Assert.Equal("원래 사이트", result.SiteName);
        Assert.Equal(["owner"], result.Admins);
        Assert.Equal(DatabaseMigrator.LatestVersion, result.SchemaVersion);

        await using var conn = new NpgsqlConnection(to.ConnectionString);
        Assert.Equal("본문", await conn.ExecuteScalarAsync<string>("SELECT body FROM entries WHERE public_id = 'AbCdEfGhIjKl'"));
        Assert.Equal(1, await conn.ExecuteScalarAsync<int>("SELECT count(*) FROM admin_events WHERE action = 'restore'"));
        // New rows don't reuse restored ids.
        var next = await conn.ExecuteScalarAsync<long>("INSERT INTO users (username, password_hash) VALUES ('new', 'x') RETURNING id");
        Assert.True(next > await conn.ExecuteScalarAsync<long>("SELECT id FROM users WHERE username = 'owner'"));
        // The upload and the key: the sealed secret opens on the new server.
        var restoredFile = Path.Combine(to.Root, "files", FileStorage.RelativePathFor(fileId));
        Assert.Equal(bytes, await File.ReadAllBytesAsync(restoredFile));
        var box = SecretBox.FromConfiguration(Config(to), new Env(to.Root));
        var sealedSecret = await conn.ExecuteScalarAsync<byte[]>("SELECT sealed FROM oauth_credentials WHERE provider = 'github'");
        Assert.Equal("s3cret"u8.ToArray(), box.Open(sealedSecret!, "test:github"));
        Assert.Empty(Directory.GetFiles(to.Root, ".restore-*"));
    }

    [Fact]
    public async Task A_changed_or_wrongly_unlocked_backup_touches_nothing()
    {
        if (Server is null) return;
        await using var from = await NewSiteAsync();
        await using var to = await NewSiteAsync();
        var (writer, _, _) = await SeedAsync(from);
        var backup = await BackupAsync(writer, "backup password", encrypt: true);
        var restorer = new BackupRestorer(NullLogger<BackupRestorer>.Instance);

        var tampered = (byte[])backup.Clone();
        tampered[tampered.Length / 2] ^= 0x40;
        foreach (var (file, password) in new[] { (tampered, "backup password"), (backup, "wrong password") })
        {
            var e = await Assert.ThrowsAsync<BackupException>(() =>
                restorer.RestoreAsync(new MemoryStream(file), password, Target(to), Http.RequestMeta.None, null, default));
            Assert.Equal("backup.verification_failed", e.Code);
        }
        await using var conn = new NpgsqlConnection(to.ConnectionString);
        Assert.Equal(0, await conn.ExecuteScalarAsync<int>(
            "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'"));
        Assert.False(Directory.Exists(Path.Combine(to.Root, "files")) && Directory.EnumerateFileSystemEntries(Path.Combine(to.Root, "files")).Any());
        Assert.False(File.Exists(Path.Combine(to.Root, "secret.key")));
        Assert.Empty(Directory.GetFiles(to.Root, ".restore-*"));
    }

    [Fact]
    public async Task A_database_with_a_site_in_it_is_refused()
    {
        if (Server is null) return;
        await using var from = await NewSiteAsync();
        var (writer, _, _) = await SeedAsync(from);
        var backup = await BackupAsync(writer, "backup password", encrypt: false);
        var e = await Assert.ThrowsAsync<BackupException>(() => new BackupRestorer(NullLogger<BackupRestorer>.Instance)
            .RestoreAsync(new MemoryStream(backup), "backup password", Target(from), Http.RequestMeta.None, null, default));
        Assert.Equal("setup.db_not_empty", e.Code);
    }
}
