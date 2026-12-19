using Bytelog.Api.Maintenance;
using Dapper;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;

namespace Bytelog.Api.Tests;

public class UninstallTests
{
    private sealed class Clock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = now;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    // ---- who may ------------------------------------------------------------------------------------

    [Theory]
    [InlineData(true, true, true, 0, UninstallRules.Verdict.Allowed)]
    [InlineData(true, true, false, 1, UninstallRules.Verdict.Allowed)]       // a passkey is a second factor too
    [InlineData(true, true, false, 0, UninstallRules.Verdict.NoSecondFactor)]
    [InlineData(true, false, true, 2, UninstallRules.Verdict.NoPassword)]    // an SNS account has no password to ask
    [InlineData(false, true, true, 2, UninstallRules.Verdict.NotAdmin)]
    public void Only_an_admin_with_a_password_and_a_second_factor(bool admin, bool local, bool totp, int passkeys, UninstallRules.Verdict expected) =>
        Assert.Equal(expected, UninstallRules.Check(admin, local, totp, passkeys));

    [Theory]
    [InlineData("내 블로그", "내 블로그", true)]
    [InlineData("  내 블로그 ", "내 블로그", true)]
    [InlineData("\u1102\u1162 \u1107\u1173\u11af\u1105\u1169\u1100\u1173", "내 블로그", true)]   // decomposed jamo = the same text
    [InlineData("내블로그", "내 블로그", false)]
    [InlineData("my blog", "My Blog", false)]
    [InlineData(null, "내 블로그", false)]
    public void The_site_name_must_be_typed_as_it_is(string? typed, string site, bool same) =>
        Assert.Equal(same, UninstallRules.SameSiteName(typed, site));

    // ---- the one-time token -------------------------------------------------------------------------

    [Fact]
    public void A_token_works_once()
    {
        var tokens = new UninstallTokens(new Clock(DateTimeOffset.UnixEpoch));
        var t = tokens.Issue(1, "site");
        Assert.True(tokens.Take(t, 1, "site"));
        Assert.False(tokens.Take(t, 1, "site"));
    }

    [Fact]
    public void A_token_expires_after_two_minutes()
    {
        var clock = new Clock(DateTimeOffset.UnixEpoch);
        var tokens = new UninstallTokens(clock);
        var t = tokens.Issue(1, "site");
        var fresh = tokens.Issue(1, "site");
        clock.Now += TimeSpan.FromSeconds(119);
        Assert.True(tokens.Take(fresh, 1, "site"));
        clock.Now += TimeSpan.FromSeconds(1);
        Assert.False(tokens.Take(t, 1, "site"));
        Assert.Equal(TimeSpan.FromMinutes(2), UninstallTokens.Lifetime);
    }

    [Fact]
    public void A_token_is_for_its_admin_and_its_site_name_and_any_misuse_spends_it()
    {
        var tokens = new UninstallTokens(new Clock(DateTimeOffset.UnixEpoch));
        var t = tokens.Issue(1, "site");
        Assert.False(tokens.Take(t, 2, "site"));
        Assert.False(tokens.Take(t, 1, "site"));     // spent by the wrong user's try
        var u = tokens.Issue(1, "site");
        Assert.False(tokens.Take(u, 1, "other"));
        Assert.False(tokens.Take(u, 1, "site"));
        Assert.False(tokens.Take("made-up", 1, "site"));
        Assert.False(tokens.Take(null, 1, "site"));
    }

    // ---- what goes ----------------------------------------------------------------------------------

    private static UninstallPlan Plan(string contentRoot, string? filesRoot = null) => new(
        "", Path.Combine(contentRoot, "storage"), filesRoot ?? Path.Combine(contentRoot, "storage", "files"),
        Path.Combine(contentRoot, "storage", "site-icon"),
        [Path.Combine(contentRoot, "storage", "geoip", "city.mmdb"), Path.Combine(contentRoot, "storage", "geoip", "asn.mmdb")],
        Path.Combine(contentRoot, "storage", "config", "database.json"), Path.Combine(contentRoot, "storage", "data-protection"),
        Path.Combine(contentRoot, "storage", "secret.key"));

    private static void Fill(string root)
    {
        foreach (var f in new[] { "storage/files/ab/cd/abcd", "storage/site-icon/0123456789abcdef/icon-32.png", "storage/geoip/city.mmdb",
                                  "storage/config/database.json", "storage/data-protection/key-1.xml", "storage/secret.key", "storage/stray.tmp",
                                  "appsettings.json", "Bytelog.Api.dll" })
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Path.Combine(root, f))!);
            File.WriteAllText(Path.Combine(root, f), "x");
        }
    }

    [Fact]
    public async Task Storage_is_emptied_and_running_again_finishes_or_does_nothing()
    {
        var root = Directory.CreateTempSubdirectory("bytelog-uninstall-").FullName;
        try
        {
            Fill(root);
            var plan = Plan(root);
            var uninstaller = new Uninstaller(NullLogger<Uninstaller>.Instance);
            // A removal that stopped half way leaves its marker; the next start finishes it.
            File.WriteAllText(plan.MarkerPath, """{"startedAt":"2026-12-19T00:00:00Z","by":"owner","ip":null,"done":["database","redis"]}""");
            Assert.True(Uninstaller.Interrupted(plan));
            await uninstaller.FinishInterruptedAsync(plan, null, default);
            Assert.Empty(Directory.EnumerateFileSystemEntries(plan.StorageRoot));
            Assert.False(Uninstaller.Interrupted(plan));
            // The program and its settings stay.
            Assert.True(File.Exists(Path.Combine(root, "appsettings.json")) && File.Exists(Path.Combine(root, "Bytelog.Api.dll")));
            // Again: nothing to do, no error.
            await uninstaller.RunAsync(plan, null, 0, "owner", null, default);
            Assert.Empty(Directory.EnumerateFileSystemEntries(plan.StorageRoot));
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public async Task A_folder_set_to_the_content_root_itself_is_never_deleted()
    {
        var root = Directory.CreateTempSubdirectory("bytelog-uninstall-").FullName;
        try
        {
            Fill(root);
            await new Uninstaller(NullLogger<Uninstaller>.Instance).RunAsync(Plan(root, filesRoot: root), null, 0, "owner", null, default);
            Assert.True(File.Exists(Path.Combine(root, "Bytelog.Api.dll")));
            Assert.Empty(Directory.EnumerateFileSystemEntries(Path.Combine(root, "storage")));
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    // ---- the database (BYTELOG_TEST_PG, see BackupRoundTripTests) -------------------------------------

    private static async Task<int> CountAsync(string cs) =>
        await new NpgsqlConnection(cs).ExecuteScalarAsync<int>("""
            SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public')
                 + (SELECT count(*) FROM pg_extension WHERE extname = 'pg_trgm')
            """);

    private static async Task MigrateAsync(string cs)
    {
        await using var ds = NpgsqlDataSource.Create(cs);
        await new Data.DatabaseMigrator(ds, NullLogger<Data.DatabaseMigrator>.Instance).MigrateAsync();
    }

    [Fact]
    public async Task The_database_is_left_empty_by_its_owner_and_again_without_error()
    {
        var server = Environment.GetEnvironmentVariable("BYTELOG_TEST_PG");
        if (server is null) return;
        var db = "bytelog_test_" + Guid.NewGuid().ToString("N")[..10];
        await using (var c = new NpgsqlConnection(server)) await c.ExecuteAsync($"CREATE DATABASE \"{db}\"");
        var cs = new NpgsqlConnectionStringBuilder(server) { Database = db }.ConnectionString;
        try
        {
            await MigrateAsync(cs);
            Assert.True(await CountAsync(cs) > 50);
            await Uninstaller.DropDatabaseObjectsAsync(cs, default);
            Assert.Equal(0, await CountAsync(cs));
            await Uninstaller.DropDatabaseObjectsAsync(cs, default);
            Assert.Equal(0, await CountAsync(cs));
            await MigrateAsync(cs);      // and the empty schema takes bytelog again
            Assert.True(await CountAsync(cs) > 50);
        }
        finally
        {
            NpgsqlConnection.ClearAllPools();
            await using var c = new NpgsqlConnection(server);
            await c.ExecuteAsync($"DROP DATABASE IF EXISTS \"{db}\" WITH (FORCE)");
        }
    }

    [Fact]
    public async Task A_role_that_does_not_own_the_schema_drops_what_it_owns_and_nothing_else()
    {
        var server = Environment.GetEnvironmentVariable("BYTELOG_TEST_PG");
        if (server is null) return;
        var id = Guid.NewGuid().ToString("N")[..10];
        var (db, role) = ($"bytelog_test_{id}", $"bytelog_app_{id}");
        await using (var c = new NpgsqlConnection(server))
        {
            await c.ExecuteAsync($"CREATE ROLE {role} LOGIN PASSWORD 'pw'");
            await c.ExecuteAsync($"CREATE DATABASE \"{db}\"");
        }
        var admin = new NpgsqlConnectionStringBuilder(server) { Database = db }.ConnectionString;
        var app = new NpgsqlConnectionStringBuilder(server) { Database = db, Username = role, Password = "pw" }.ConnectionString;
        try
        {
            await using (var c = new NpgsqlConnection(admin))
            {
                await c.ExecuteAsync($"GRANT CREATE, USAGE ON SCHEMA public TO {role}");
                await c.ExecuteAsync("CREATE EXTENSION pg_trgm; CREATE TABLE public.someone_elses (id int)");
            }
            await MigrateAsync(app);
            await Uninstaller.DropDatabaseObjectsAsync(app, default);
            await Uninstaller.DropDatabaseObjectsAsync(app, default);
            await using var check = new NpgsqlConnection(admin);
            var left = (await check.QueryAsync<string>("""
                SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'
                """)).ToList();
            Assert.Equal(["someone_elses"], left);   // only what the app's role did not make
            Assert.Equal(1, await check.ExecuteScalarAsync<int>("SELECT count(*) FROM pg_extension WHERE extname = 'pg_trgm'"));
        }
        finally
        {
            NpgsqlConnection.ClearAllPools();
            await using var c = new NpgsqlConnection(server);
            await c.ExecuteAsync($"DROP DATABASE IF EXISTS \"{db}\" WITH (FORCE)");
            await c.ExecuteAsync($"DROP ROLE IF EXISTS {role}");
        }
    }
}
