using Bytelog.Api.Data;
using Bytelog.Api.Entries;
using Bytelog.Api.Files;
using Dapper;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Npgsql;

namespace Bytelog.Api.Tests;

/// <summary>
/// Deleting a post wipes its whole thread in the database (bytelog_wipe_thread) and on disk: every
/// reply's content, history, parts and drafts, and the files nothing else uses. Against a real
/// PostgreSQL given as BYTELOG_TEST_PG (see <see cref="BackupRoundTripTests"/>); without it these return at once.
/// </summary>
public class ThreadWipeTests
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
        public required NpgsqlDataSource Data { get; init; }
        public required string Root { get; init; }
        public required FileStorage Storage { get; init; }
        public required EntryRepository Entries { get; init; }
        public required FilePurger Purger { get; init; }

        public async ValueTask DisposeAsync()
        {
            await Data.DisposeAsync();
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
        var data = NpgsqlDataSource.Create(new NpgsqlConnectionStringBuilder(Server) { Database = db }.ConnectionString);
        await new DatabaseMigrator(data, NullLogger<DatabaseMigrator>.Instance).MigrateAsync();
        var root = Directory.CreateTempSubdirectory("bytelog-wipe-").FullName;
        var storage = new FileStorage(Options.Create(new FileStorageOptions { Path = Path.Combine(root, "files") }), new Env(root));
        var purger = new FilePurger(data, storage, NullLogger<FilePurger>.Instance);
        return new Site
        {
            Db = db, Data = data, Root = root, Storage = storage, Purger = purger,
            Entries = new EntryRepository(data, new Translation.TranslationQueue(), purger),
        };
    }

    private static async Task<long> UserAsync(Site s, string name)
    {
        await using var conn = await s.Data.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<long>("INSERT INTO users (username, password_hash) VALUES (@name, 'x') RETURNING id", new { name });
    }

    private static async Task<Guid> UploadAsync(Site s, long uploader)
    {
        var id = Guid.NewGuid();
        var stored = await s.Storage.SaveAsync(id, new MemoryStream(Guid.NewGuid().ToByteArray()), default);
        await new FileRepository(s.Data).InsertAsync(new FileRow
        {
            Id = id, UploaderId = uploader, FileName = "a.bin", ContentType = "application/octet-stream", SizeBytes = stored.Size, Sha256 = stored.Sha256,
        });
        return id;
    }

    private static EntryDraft Draft(bool root, string body, params Guid[] files)
    {
        Assert.True(EntryRules.TryValidate(root, null, null, root ? "제목" : null, body, root ? ["태그"] : null, files, null, null, out var d, out var e),
            string.Join(",", e.Keys));
        return d;
    }

    private static async Task<(long Id, string PublicId)> CreateAsync(Site s, long author, string? parent, EntryDraft draft)
    {
        var (status, publicId) = await s.Entries.CreateAsync(author, parent, draft);
        Assert.Equal(EntryWriteStatus.Ok, status);
        return ((await s.Entries.GetAsync(publicId!))!.Id, publicId!);
    }

    private static async Task<long> CountAsync(Site s, string sql, object args)
    {
        await using var conn = await s.Data.OpenConnectionAsync();
        return await conn.ExecuteScalarAsync<long>(sql, args);
    }

    private static bool FileOnDisk(Site s, Guid id) => s.Storage.OpenRead(id) is { } st && Dispose(st);
    private static bool Dispose(Stream st) { st.Dispose(); return true; }

    [Fact]
    public async Task Deleting_a_post_wipes_its_thread_and_the_files_only_it_used()
    {
        if (Server is null) return;
        await using var s = await NewSiteAsync();
        var alice = await UserAsync(s, "alice");
        var bob = await UserAsync(s, "bob");
        var postFile = await UploadAsync(s, alice);
        var replyFile = await UploadAsync(s, bob);
        var shared = await UploadAsync(s, bob);
        var historic = await UploadAsync(s, bob);

        var post = await CreateAsync(s, alice, null, Draft(true, "글 본문", postFile));
        var reply = await CreateAsync(s, bob, post.PublicId, Draft(false, "첫 댓글", historic));
        // An edit: the old version (with `historic`) stays only in the history.
        Assert.Equal(EntryWriteStatus.Ok, await s.Entries.UpdateAsync(reply.Id, bob, Draft(false, "고친 댓글", replyFile, shared)));
        var deep = await CreateAsync(s, alice, reply.PublicId, Draft(false, "대댓글"));
        var withdrawn = await CreateAsync(s, bob, post.PublicId, Draft(false, "작성자가 지운 댓글"));
        Assert.True(await s.Entries.DeleteAsync(withdrawn.Id, "author", bob));
        var elsewhere = await CreateAsync(s, bob, null, Draft(true, "다른 글", shared));
        await using (var conn = await s.Data.OpenConnectionAsync())
            await conn.ExecuteAsync("INSERT INTO drafts (id, user_id, target, data) VALUES (gen_random_uuid(), @bob, @t, '{}')",
                new { bob, t = $"reply:{reply.PublicId}" });

        Assert.True(await s.Entries.DeleteAsync(post.Id));

        long[] ids = [post.Id, reply.Id, deep.Id, withdrawn.Id];
        Assert.Equal(0, await CountAsync(s, """
            SELECT count(*) FROM entries WHERE id = ANY(@ids)
              AND (body <> '' OR ciphertext IS NOT NULL OR deleted_at IS NULL OR deleted_by IS NOT NULL
                   OR (parent_id IS NOT NULL AND title IS NOT NULL))
            """, new { ids }));
        foreach (var table in new[] { "entry_revisions", "entry_files", "entry_tags", "entry_references", "entry_translations", "entry_thumbnails" })
            Assert.Equal(0, await CountAsync(s, $"SELECT count(*) FROM {table} WHERE entry_id = ANY(@ids)", new { ids }));
        Assert.Equal(0, await CountAsync(s, "SELECT count(*) FROM drafts WHERE target LIKE 'reply:%'", new { }));

        // Files only the thread used are gone, rows and bytes; the one another post shows stays.
        foreach (var gone in new[] { postFile, replyFile, historic })
        {
            Assert.Equal(0, await CountAsync(s, "SELECT count(*) FROM files WHERE id = @gone", new { gone }));
            Assert.False(FileOnDisk(s, gone));
        }
        Assert.Equal(1, await CountAsync(s, "SELECT count(*) FROM files WHERE id = @shared", new { shared }));
        Assert.True(FileOnDisk(s, shared));
        Assert.Equal(0, await CountAsync(s, "SELECT count(*) FROM file_purges", new { }));
        Assert.Equal(1, await CountAsync(s, "SELECT count(*) FROM entry_files WHERE entry_id = @id", new { id = elsewhere.Id }));

        // Nothing left to restore.
        Assert.Equal(EntryWriteStatus.NotRestorable, await s.Entries.RestoreAsync(withdrawn.Id, alice));
    }

    [Fact]
    public async Task Threads_of_posts_deleted_before_go_the_same_way()
    {
        if (Server is null) return;
        await using var s = await NewSiteAsync();
        var alice = await UserAsync(s, "alice");
        var file = await UploadAsync(s, alice);
        var post = await CreateAsync(s, alice, null, Draft(true, "예전 글"));
        var reply = await CreateAsync(s, alice, post.PublicId, Draft(false, "남아 있던 댓글", file));
        await using (var conn = await s.Data.OpenConnectionAsync())
        {
            // A post deleted the old way: its own content gone, its replies kept.
            await conn.ExecuteAsync("UPDATE entries SET title = '', body = '', deleted_at = now() WHERE id = @id", new { id = post.Id });
            // What migration 0031 runs over them.
            await conn.ExecuteAsync("SELECT bytelog_wipe_thread(id) FROM entries WHERE parent_id IS NULL AND deleted_at IS NOT NULL");
        }
        Assert.Equal(1, await CountAsync(s, "SELECT count(*) FROM file_purges", new { }));
        await s.Purger.PurgeAsync();   // what the API does when it starts
        Assert.Equal(0, await CountAsync(s, "SELECT count(*) FROM entries WHERE id = @id AND (body <> '' OR deleted_at IS NULL)", new { id = reply.Id }));
        Assert.Equal(0, await CountAsync(s, "SELECT count(*) FROM entry_revisions WHERE entry_id = @id", new { id = reply.Id }));
        Assert.Equal(0, await CountAsync(s, "SELECT count(*) FROM files", new { }));
        Assert.False(FileOnDisk(s, file));
        Assert.Equal(0, await CountAsync(s, "SELECT count(*) FROM file_purges", new { }));
    }

    [Fact]
    public void The_wipe_clears_every_table_that_holds_an_entrys_content()
    {
        // Tables keyed by an entry (ON DELETE CASCADE) hold its content; the wipe must clear each one.
        // visits only point at an entry (SET NULL) and keep no content.
        var all = string.Join("\n", DatabaseMigrator.Scripts.Select(x => x.Sql));
        var tables = System.Text.RegularExpressions.Regex.Matches(all,
                @"CREATE TABLE (\w+) \((?:(?!CREATE TABLE).)*?entry_id\s+bigint[^,\n]*REFERENCES entries \(id\) ON DELETE CASCADE",
                System.Text.RegularExpressions.RegexOptions.Singleline)
            .Select(m => m.Groups[1].Value).Distinct().ToList();
        Assert.Contains("entry_revisions", tables);
        var wipe = DatabaseMigrator.Scripts.Single(x => x.Version == "0031_thread_purge").Sql;
        foreach (var t in tables) Assert.Matches($@"DELETE FROM {t}\s+WHERE entry_id = ANY \(ids\)", wipe);
    }
}
