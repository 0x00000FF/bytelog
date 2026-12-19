using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text.Json;
using Dapper;
using Npgsql;
using StackExchange.Redis;

namespace Bytelog.Api.Maintenance;

/// <summary>Who may remove the install: an admin with a password and a second factor (an authenticator or a passkey).</summary>
public static class UninstallRules
{
    public enum Verdict { Allowed, NotAdmin, NoPassword, NoSecondFactor }

    public static Verdict Check(bool isAdmin, bool localAccount, bool totp, int passkeys) =>
        !isAdmin ? Verdict.NotAdmin
        : !localAccount ? Verdict.NoPassword
        : !totp && passkeys == 0 ? Verdict.NoSecondFactor
        : Verdict.Allowed;

    /// <summary>The site's name as typed: the same text once both are normalized (NFC, outer spaces).</summary>
    public static bool SameSiteName(string? typed, string siteName) =>
        typed is not null && string.Equals(Text.PlainText.Normalize(typed, singleLine: true), Text.PlainText.Normalize(siteName, singleLine: true), StringComparison.Ordinal);
}

/// <summary>
/// One-time tokens for removing the install, issued once the password and the second factor passed:
/// good for <see cref="Lifetime"/>, for that admin and that site name, and taken (gone) by the first use.
/// </summary>
public sealed class UninstallTokens(TimeProvider clock)
{
    public static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(2);
    private readonly ConcurrentDictionary<string, (long UserId, string SiteName, DateTimeOffset Expires)> _tokens = new();

    public string Issue(long userId, string siteName)
    {
        var now = clock.GetUtcNow();
        foreach (var (k, v) in _tokens) if (v.Expires <= now) _tokens.TryRemove(k, out _);
        var token = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).Replace('+', '-').Replace('/', '_').TrimEnd('=');
        _tokens[token] = (userId, siteName, now + Lifetime);
        return token;
    }

    /// <summary>True once per token: same admin, same site name, not expired. Any use takes it.</summary>
    public bool Take(string? token, long userId, string? siteName)
    {
        if (string.IsNullOrEmpty(token) || !_tokens.TryRemove(token, out var t)) return false;
        return t.UserId == userId && t.Expires > clock.GetUtcNow() && UninstallRules.SameSiteName(siteName, t.SiteName);
    }
}

/// <summary>What removing the install deletes, and where. Every path is derived from the same settings the site uses.</summary>
public sealed record UninstallPlan(
    string ConnectionString, string StorageRoot, string FilesRoot, string SiteIconRoot, string[] GeoIpFiles, string DatabaseConfigPath,
    string DataProtectionPath, string? KeyPath)
{
    public static UninstallPlan From(IConfiguration config, IHostEnvironment env, string connectionString)
    {
        var files = config.GetSection(Files.FileStorageOptions.Section).Get<Files.FileStorageOptions>() ?? new Files.FileStorageOptions();
        var geo = config.GetSection(Http.GeoIpOptions.Section).Get<Http.GeoIpOptions>() ?? new Http.GeoIpOptions();
        return new UninstallPlan(
            connectionString,
            Path.GetFullPath(Path.Combine(env.ContentRootPath, "storage")),
            Files.FileStorage.RootOf(files, env),
            Settings.SiteIconStore.RootOf(config, env),
            [Path.GetFullPath(Path.Combine(env.ContentRootPath, geo.CityPath)), Path.GetFullPath(Path.Combine(env.ContentRootPath, geo.AsnPath))],
            Setup.DatabaseConfigFile.PathOf(config, env),
            DataProtectionPathOf(config, env),
            Security.SecretBox.KeyPathOf(config, env));
    }

    /// <summary>Where the Data Protection keys (cookies, the 2FA ticket) are kept: DataProtection:KeyPath, default storage/data-protection.</summary>
    public static string DataProtectionPathOf(IConfiguration config, IHostEnvironment env) =>
        Path.GetFullPath(Path.Combine(env.ContentRootPath, config["DataProtection:KeyPath"] ?? "storage/data-protection"));

    /// <summary>The marker left while a removal is under way: a later start finishes it.</summary>
    public string MarkerPath => Path.Combine(StorageRoot, ".uninstalling");
}

/// <summary>
/// Removes everything this install put on the server: the database's objects, the Redis keys, the
/// storage (uploads, icon, GeoIP, settings file, Data Protection keys, the secret key last). Each step
/// can run again: a removal that stops half way is finished by running it again, or by the next start
/// (the marker in the storage folder says one was under way). The program itself stays.
/// </summary>
public sealed class Uninstaller(ILogger<Uninstaller> log)
{
    /// <summary>Set while a removal runs: every other request is refused.</summary>
    public static volatile bool Closing;

    /// <summary>Set when the site was removed: the process goes back to the setup wizard instead of exiting.</summary>
    public static volatile bool BackToSetup;

    public sealed record Progress(DateTimeOffset StartedAt, string By, string? Ip, List<string> Done);

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public async Task RunAsync(UninstallPlan plan, IConnectionMultiplexer? redis, int redisDb, string by, string? ip, CancellationToken ct)
    {
        var progress = ReadMarker(plan) ?? new Progress(DateTimeOffset.UtcNow, by, ip, []);
        WriteMarker(plan, progress);
        // Without a connection string the database step already ran (its settings file goes after it).
        if (plan.ConnectionString.Length > 0) await StepAsync(plan, progress, "database", () => DropDatabaseObjectsAsync(plan.ConnectionString, ct));
        if (redis is not null) await StepAsync(plan, progress, "redis", () => DeleteRedisKeysAsync(redis, redisDb));
        await StepAsync(plan, progress, "storage", () => { DeleteStorage(plan); return Task.CompletedTask; });
        log.LogWarning("Uninstall finished: {Steps}", string.Join(", ", progress.Done));
    }

    /// <summary>A removal that stopped half way, finished at the next start (when its database no longer holds the site).</summary>
    public async Task FinishInterruptedAsync(UninstallPlan plan, string? redisConnection, CancellationToken ct)
    {
        if (ReadMarker(plan) is not { } progress) return;
        log.LogWarning("Finishing the removal of the install started {StartedAt} by {By}", progress.StartedAt, progress.By);
        IConnectionMultiplexer? redis = null;
        try
        {
            if (!string.IsNullOrEmpty(redisConnection))
            {
                var options = ConfigurationOptions.Parse(redisConnection);
                options.AbortOnConnectFail = false;
                redis = await ConnectionMultiplexer.ConnectAsync(options);
            }
            await RunAsync(plan, redis, redis is null ? -1 : ConfigurationOptions.Parse(redisConnection!).DefaultDatabase ?? 0, progress.By, progress.Ip, ct);
        }
        finally
        {
            redis?.Dispose();
        }
    }

    private async Task StepAsync(UninstallPlan plan, Progress progress, string step, Func<Task> action)
    {
        try
        {
            await action();
        }
        catch (Exception e)
        {
            log.LogError(e, "Uninstall stopped at {Step} (done: {Done}); running it again carries on", step, string.Join(", ", progress.Done));
            throw;
        }
        if (!progress.Done.Contains(step)) progress.Done.Add(step);
        if (step != "storage") WriteMarker(plan, progress);
        log.LogWarning("Uninstall: {Step} removed", step);
    }

    // ---- database -------------------------------------------------------------------------------------

    /// <summary>
    /// Everything in the public schema: dropped with the schema and the schema made again empty when this
    /// role owns it, else every object it owns there (tables, sequences, views, functions, types) one by
    /// one. The database itself and its role stay: an app cannot drop the database it is connected to.
    /// </summary>
    internal static async Task DropDatabaseObjectsAsync(string connectionString, CancellationToken ct)
    {
        var cs = new NpgsqlConnectionStringBuilder(connectionString) { CommandTimeout = 0, Pooling = false }.ConnectionString;
        await using var conn = new NpgsqlConnection(cs);
        await conn.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);
        // Owner, or a member of the owning role (PostgreSQL 15+: pg_database_owner, i.e. the database's owner).
        var ownsSchema = await conn.ExecuteScalarAsync<bool>(
            "SELECT pg_has_role(current_user, nspowner, 'MEMBER') FROM pg_namespace WHERE nspname = 'public'", transaction: tx);
        if (ownsSchema)
        {
            await conn.ExecuteAsync("DROP SCHEMA public CASCADE", transaction: tx);
            await conn.ExecuteAsync("CREATE SCHEMA public", transaction: tx);
            await conn.ExecuteAsync("GRANT USAGE ON SCHEMA public TO PUBLIC", transaction: tx);
        }
        else
        {
            // Tables first: their identity sequences go with them; the sequences left are dropped after.
            var drops = await conn.QueryAsync<string>("""
                SELECT sql FROM (
                SELECT CASE WHEN c.relkind = 'S' THEN 1 ELSE 0 END AS rank,
                       format('DROP %s IF EXISTS public.%I CASCADE', CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
                         WHEN 'S' THEN 'SEQUENCE' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END, c.relname) AS sql
                FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f') AND pg_get_userbyid(c.relowner) = current_user
                UNION ALL
                SELECT 2, format('DROP ROUTINE IF EXISTS %s CASCADE', p.oid::regprocedure)
                FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND pg_get_userbyid(p.proowner) = current_user
                  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
                UNION ALL
                SELECT 3, format('DROP TYPE IF EXISTS public.%I CASCADE', t.typname)
                FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
                WHERE n.nspname = 'public' AND t.typtype IN ('c', 'd', 'e', 'r') AND t.typrelid = 0 AND pg_get_userbyid(t.typowner) = current_user
                  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = t.oid AND d.deptype = 'e')
                ) o ORDER BY rank
                """, transaction: tx);
            foreach (var sql in drops) await conn.ExecuteAsync(sql, transaction: tx);
            await conn.ExecuteAsync("""
                DO $$ BEGIN
                  IF EXISTS (SELECT 1 FROM pg_extension e WHERE e.extname = 'pg_trgm' AND pg_get_userbyid(e.extowner) = current_user)
                  THEN DROP EXTENSION pg_trgm CASCADE; END IF;
                END $$
                """, transaction: tx);
        }
        await tx.CommitAsync(ct);
        NpgsqlConnection.ClearAllPools();
    }

    // ---- Redis ----------------------------------------------------------------------------------------

    public const string RedisPrefix = "bytelog:";

    /// <summary>Every key under bytelog's prefix in the configured database; other apps' keys stay.</summary>
    internal static async Task<long> DeleteRedisKeysAsync(IConnectionMultiplexer redis, int db)
    {
        long deleted = 0;
        var database = redis.GetDatabase(db);
        foreach (var endpoint in redis.GetEndPoints())
        {
            var server = redis.GetServer(endpoint);
            if (!server.IsConnected || server.IsReplica) continue;
            var batch = new List<RedisKey>(500);
            await foreach (var key in server.KeysAsync(db, RedisPrefix + "*", pageSize: 500))
            {
                batch.Add(key);
                if (batch.Count == 500) { deleted += await database.KeyDeleteAsync([.. batch]); batch.Clear(); }
            }
            if (batch.Count > 0) deleted += await database.KeyDeleteAsync([.. batch]);
        }
        return deleted;
    }

    // ---- storage --------------------------------------------------------------------------------------

    /// <summary>
    /// The configured folders and files, then everything left in the storage folder, the secret key and
    /// the marker last. A path that is a filesystem root, the content root or one of its parents is never
    /// deleted.
    /// </summary>
    internal static void DeleteStorage(UninstallPlan plan)
    {
        DeleteDirectory(plan.FilesRoot, plan);
        DeleteDirectory(plan.SiteIconRoot, plan);
        DeleteDirectory(plan.DataProtectionPath, plan);
        foreach (var f in plan.GeoIpFiles) DeleteFile(f, plan);
        DeleteFile(plan.DatabaseConfigPath, plan);
        if (Directory.Exists(plan.StorageRoot) && Safe(plan.StorageRoot, plan))
        {
            foreach (var entry in new DirectoryInfo(plan.StorageRoot).EnumerateFileSystemInfos())
            {
                if (entry.FullName == plan.MarkerPath || entry.FullName == plan.KeyPath) continue;
                if (entry is DirectoryInfo d) d.Delete(recursive: true);
                else entry.Delete();
            }
        }
        if (plan.KeyPath is { } key) DeleteFile(key, plan);
        DeleteFile(plan.MarkerPath, plan);
    }

    /// <summary>Never a root, the storage's own parents, or a parent of the content root.</summary>
    private static bool Safe(string path, UninstallPlan plan)
    {
        var full = Path.GetFullPath(path).TrimEnd(Path.DirectorySeparatorChar);
        if (full.Length == 0 || Path.GetPathRoot(full)?.TrimEnd(Path.DirectorySeparatorChar) == full) return false;
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile).TrimEnd(Path.DirectorySeparatorChar);
        if (string.Equals(full, home, StringComparison.Ordinal)) return false;
        var storageParent = Path.GetDirectoryName(plan.StorageRoot)!.TrimEnd(Path.DirectorySeparatorChar);
        return !(storageParent + Path.DirectorySeparatorChar).StartsWith(full + Path.DirectorySeparatorChar, StringComparison.Ordinal);
    }

    private static void DeleteDirectory(string path, UninstallPlan plan)
    {
        if (Directory.Exists(path) && Safe(path, plan)) Directory.Delete(path, recursive: true);
    }

    private static void DeleteFile(string path, UninstallPlan plan)
    {
        if (File.Exists(path) && Safe(path, plan)) File.Delete(path);
    }

    private static Progress? ReadMarker(UninstallPlan plan)
    {
        try
        {
            return File.Exists(plan.MarkerPath) ? JsonSerializer.Deserialize<Progress>(File.ReadAllText(plan.MarkerPath), Json) : null;
        }
        catch (Exception e) when (e is IOException or JsonException)
        {
            return null;
        }
    }

    private static void WriteMarker(UninstallPlan plan, Progress progress)
    {
        Directory.CreateDirectory(plan.StorageRoot);
        File.WriteAllText(plan.MarkerPath, JsonSerializer.Serialize(progress, Json));
    }

    internal static bool Interrupted(UninstallPlan plan) => File.Exists(plan.MarkerPath);
}
