using Bytelog.Api.Setup;
using Dapper;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Npgsql;

namespace Bytelog.Api.Tests;

public class SetupTests
{
    // ---- the 404 guard ------------------------------------------------------------------------------

    [Theory]
    // Installed (by this server or another) → the wizard does not exist, token or not.
    [InlineData(InstallState.Installed, false, true, true, SetupGate.NotFound)]
    [InlineData(InstallState.Installed, false, false, false, SetupGate.NotFound)]
    [InlineData(InstallState.NotInstalled, true, true, true, SetupGate.NotFound)]
    [InlineData(InstallState.NoDatabase, true, false, false, SetupGate.NotFound)]
    // Not installed: the token decides, except for the status and the license.
    [InlineData(InstallState.NoDatabase, false, true, false, SetupGate.Forbidden)]
    [InlineData(InstallState.NotInstalled, false, true, false, SetupGate.Forbidden)]
    [InlineData(InstallState.NoDatabase, false, true, true, SetupGate.Open)]
    [InlineData(InstallState.NotInstalled, false, false, false, SetupGate.Open)]
    // A configured database that does not answer: no guessing either way.
    [InlineData(InstallState.Unreachable, false, true, true, SetupGate.Unavailable)]
    public void Every_request_is_decided_from_the_state_it_finds(InstallState state, bool installedHere, bool needsToken, bool tokenOk, SetupGate expected) =>
        Assert.Equal(expected, SetupEndpoints.Decide(state, installedHere, needsToken, tokenOk));

    // ---- the setup token ----------------------------------------------------------------------------

    [Fact]
    public void Token_is_120_random_bits_in_unambiguous_base32()
    {
        var a = SetupToken.New();
        Assert.Equal(24, a.Length);
        Assert.All(a, c => Assert.Contains(c, "0123456789ABCDEFGHJKMNPQRSTVWXYZ"));
        Assert.NotEqual(a, SetupToken.New());
        Assert.Equal("ABCD-EFGH-JKMN", SetupToken.Format("ABCDEFGHJKMN"));
    }

    [Fact]
    public void Token_matches_however_it_is_typed_and_stops_once_spent()
    {
        var t = new SetupToken();
        var shown = t.Current(null);
        Assert.True(t.Matches(shown));
        Assert.True(t.Matches(shown.ToLowerInvariant().Replace("-", " ")));
        Assert.False(t.Matches(shown[..^1] + (shown[^1] == '0' ? '1' : '0')));
        Assert.False(t.Matches(""));
        Assert.False(t.Matches(null));
        t.Spend();
        Assert.False(t.Matches(shown));
        // A site removed later asks for a new one.
        var next = t.Current(null);
        Assert.NotEqual(shown, next);
        Assert.True(t.Matches(next));
    }

    [Fact]
    public void Configured_token_is_used_and_read_back_without_ambiguity()
    {
        var t = new SetupToken();
        Assert.Equal("SM0K-ESET-UPT0-KEN0-000", t.Current("smoke-setup-token-0000"));
        Assert.True(t.Matches("SMOKE-SETUP-TOKEN-0000"));
        Assert.True(t.Matches("sm0ke setup t0ken 0000"));
        Assert.False(t.Matches("smoke-setup-token-0001"));
        // Too short to be a secret: a random one instead.
        Assert.Equal(29, new SetupToken().Current("short").Length);
    }

    // ---- the database the wizard is given -----------------------------------------------------------

    [Fact]
    public void Database_input_is_checked_field_by_field()
    {
        var (errors, cs) = SetupDatabase.Build(new DatabaseInput("db.example.com; Host=evil", 70000, "", "u\u0001", new string('x', 2000), "sometimes"));
        Assert.Null(cs);
        Assert.Equal(new[] { "host", "port", "database", "username", "password", "sslMode" }.Order(), errors.Keys.Order());
        Assert.Equal("setup.db_host", errors["host"][0]);
    }

    [Fact]
    public void Database_input_becomes_an_escaped_connection_string()
    {
        var (errors, cs) = SetupDatabase.Build(new DatabaseInput("localhost", 5433, "blog", "bytelog", "p;w'd=1", "verify-full"));
        Assert.Empty(errors);
        var b = new NpgsqlConnectionStringBuilder(cs);
        Assert.Equal(("localhost", 5433, "blog", "bytelog", "p;w'd=1", SslMode.VerifyFull), (b.Host, b.Port, b.Database, b.Username, b.Password, b.SslMode));
        var shown = SetupDatabase.Describe(cs!);
        Assert.Equal(new DatabaseInfo("localhost", 5433, "blog", "bytelog", "verify-full"), shown);
    }

    // ---- is it installed? ---------------------------------------------------------------------------

    private sealed class Env(string root) : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = "Development";
        public string ApplicationName { get; set; } = "Bytelog.Api";
        public string ContentRootPath { get; set; } = root;
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }

    private static IConfiguration Config(string? cs) => new ConfigurationBuilder()
        .AddInMemoryCollection(new Dictionary<string, string?> { ["ConnectionStrings:Bytelog"] = cs }).Build();

    [Fact]
    public async Task Without_a_database_it_is_not_installed()
    {
        var root = Directory.CreateTempSubdirectory("bytelog-setup-").FullName;
        try
        {
            Assert.Equal(InstallState.NoDatabase, await new InstallProbe(Config(""), new Env(root)).StateAsync());
            // The wizard's file is read fresh on every question.
            var path = DatabaseConfigFile.PathOf(Config(""), new Env(root));
            DatabaseConfigFile.Write(path, "Host=127.0.0.1;Port=1;Database=x;Username=x;Password=x;Timeout=1");
            if (!OperatingSystem.IsWindows()) Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(path));
            Assert.Equal(InstallState.Unreachable, await new InstallProbe(Config(""), new Env(root)).StateAsync());
            // Configuration wins over the file.
            Assert.Equal("Host=configured", new InstallProbe(Config("Host=configured"), new Env(root)).ConnectionString());
            DatabaseConfigFile.Delete(path);
            Assert.Null(new InstallProbe(Config(null), new Env(root)).ConnectionString());
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    /// <summary>With BYTELOG_TEST_PG (see BackupRoundTripTests): an empty database, then bytelog's schema, then an admin.</summary>
    [Fact]
    public async Task Installed_means_an_admin_in_the_database()
    {
        var server = Environment.GetEnvironmentVariable("BYTELOG_TEST_PG");
        if (server is null) return;
        var db = "bytelog_test_" + Guid.NewGuid().ToString("N")[..10];
        await using (var c = new NpgsqlConnection(server)) await c.ExecuteAsync($"CREATE DATABASE \"{db}\"");
        var cs = new NpgsqlConnectionStringBuilder(server) { Database = db }.ConnectionString;
        var root = Directory.CreateTempSubdirectory("bytelog-setup-").FullName;
        try
        {
            var probe = new InstallProbe(Config(cs), new Env(root));
            Assert.Equal(InstallState.NotInstalled, await probe.StateAsync());
            Assert.Equal("empty", (await SetupDatabase.CheckAsync(cs, default)).Contents);
            await using (var ds = NpgsqlDataSource.Create(cs))
                await new Data.DatabaseMigrator(ds, Microsoft.Extensions.Logging.Abstractions.NullLogger<Data.DatabaseMigrator>.Instance).MigrateAsync();
            Assert.Equal(InstallState.NotInstalled, await probe.StateAsync());
            Assert.Equal("schemaOnly", (await SetupDatabase.CheckAsync(cs, default)).Contents);
            await using var conn = new NpgsqlConnection(cs);
            await conn.ExecuteAsync("INSERT INTO users (username, password_hash) VALUES ('member', 'x')");
            Assert.Equal(InstallState.NotInstalled, await probe.StateAsync());
            var e = await Assert.ThrowsAsync<SetupProblem>(() => SetupDatabase.CheckAsync(cs, default));
            Assert.Equal("setup.db_not_empty", e.Code);
            await conn.ExecuteAsync("UPDATE users SET is_admin = true");
            Assert.Equal(InstallState.Installed, await probe.StateAsync());
            var bad = new NpgsqlConnectionStringBuilder(cs) { Password = "wrong password" }.ConnectionString;
            Assert.Equal("setup.db_auth", (await Assert.ThrowsAsync<SetupProblem>(() => SetupDatabase.CheckAsync(bad, default))).Code);
            var missing = new NpgsqlConnectionStringBuilder(cs) { Database = db + "_none" }.ConnectionString;
            Assert.Equal("setup.db_missing", (await Assert.ThrowsAsync<SetupProblem>(() => SetupDatabase.CheckAsync(missing, default))).Code);
        }
        finally
        {
            NpgsqlConnection.ClearAllPools();
            await using (var c = new NpgsqlConnection(server)) await c.ExecuteAsync($"DROP DATABASE IF EXISTS \"{db}\" WITH (FORCE)");
            Directory.Delete(root, recursive: true);
        }
    }
}
