using System.Text.Json;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Maintenance;

/// <summary>Where a backup is restored: an empty database and the folders the new server uses.</summary>
/// <param name="KeyPath">The key file to write; null when the server's key comes from configuration (Secrets:Key).</param>
/// <param name="WorkDirectory">Where the upload is kept while it is checked (deleted afterwards).</param>
public sealed record RestoreTarget(string ConnectionString, string FilesRoot, string SiteIconRoot, string? KeyPath, string WorkDirectory);

/// <summary>What was restored.</summary>
public sealed record RestoreResult(string SiteName, DateTimeOffset CreatedAt, string SchemaVersion, IReadOnlyList<string> Admins, int Files, bool Encrypted);

/// <summary>
/// Restores a backup into an empty database, in two passes. First the whole upload is read once and
/// its HMAC checked, while the payload is kept in a temporary file; a wrong password or any change to
/// the file stops it there, before anything is touched. Then, from that file: the schema is built up to
/// the backup's migrations, the tables loaded (COPY binary), the newer migrations applied, all in one
/// transaction; files and the key are written to staging folders and moved into place only after every
/// record matched the manifest. The transaction commits last; anything going wrong rolls it back and
/// removes what was staged.
/// </summary>
public sealed class BackupRestorer(ILogger<BackupRestorer> log)
{
    private const int MaxSmallRecord = 64 << 20;

    /// <param name="beforeCommit">Runs once everything is in place, right before the commit (the wizard writes the database setting).</param>
    public async Task<RestoreResult> RestoreAsync(
        Stream input, string password, RestoreTarget target, Http.RequestMeta meta, Func<Task>? beforeCommit, CancellationToken ct)
    {
        Directory.CreateDirectory(target.WorkDirectory);
        var id = Guid.NewGuid().ToString("N")[..12];
        var payloadPath = Path.Combine(target.WorkDirectory, $".restore-{id}.payload");
        var filesStage = $"{target.FilesRoot.TrimEnd('/', '\\')}.restore-{id}";
        var iconStage = $"{target.SiteIconRoot.TrimEnd('/', '\\')}.restore-{id}";
        try
        {
            // ---- pass 1: the HMAC over the whole file; the payload goes to a temporary file ----
            BackupHeader header;
            byte[] rawHeader;
            BackupKeys keys;
            await using (var copy = OwnerOnly(payloadPath))
                (header, rawHeader, keys) = await BackupFormat.VerifyAsync(input, password, copy, ct);

            // ---- pass 2: the verified payload ----
            await using var file = new FileStream(payloadPath, FileMode.Open, FileAccess.Read, FileShare.None, 81920, useAsync: true);
            Stream payload = file;
            ChunkDecryptStream? decrypt = null;
            if (header.Encryption is { } e) payload = decrypt = new ChunkDecryptStream(file, keys.EncryptionKey, rawHeader, e.ChunkSize);
            try
            {
                return await LoadAsync(new RecordReader(payload), header.Encryption is not null, target, filesStage, iconStage, meta, beforeCommit, ct);
            }
            finally
            {
                decrypt?.Dispose();
            }
        }
        finally
        {
            TryDelete(payloadPath);
            TryDeleteDirectory(filesStage);
            TryDeleteDirectory(iconStage);
        }
    }

    private async Task<RestoreResult> LoadAsync(
        RecordReader reader, bool encrypted, RestoreTarget target, string filesStage, string iconStage, Http.RequestMeta meta,
        Func<Task>? beforeCommit, CancellationToken ct)
    {
        var first = await reader.NextAsync(ct) ?? throw new BackupException("backup.corrupt");
        if (first.Kind != RecordKind.Preamble) throw new BackupException("backup.corrupt");
        var preambleBytes = await first.Data.ReadAllAsync(MaxSmallRecord, ct);
        var preambleDigest = first.Data.Digest;
        var preamble = Parse<BackupPreamble>(preambleBytes);
        if (preamble.Format != BackupFormat.FormatVersion || preamble.Encrypted != encrypted || preamble.Tables is null || preamble.Migrations is null)
            throw new BackupException("backup.corrupt");
        var plan = BackupRules.Plan(preamble.Migrations, [.. Data.DatabaseMigrator.Scripts.Select(s => s.Version)]);

        var builder = new NpgsqlConnectionStringBuilder(target.ConnectionString) { CommandTimeout = 0 };
        await using var conn = new NpgsqlConnection(builder.ConnectionString);
        await conn.OpenAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);
        await Data.DatabaseMigrator.LockAsync(conn, tx);
        switch (await Setup.InstallProbe.InspectAsync(conn, tx))
        {
            case Setup.DatabaseContents.Empty: break;
            case Setup.DatabaseContents.SchemaOnly: await Setup.InstallProbe.DropLeftoversAsync(conn, tx); break;
            default: throw new BackupException("setup.db_not_empty");
        }

        // The schema as the backup's site had it.
        await Data.DatabaseMigrator.ApplyAsync(conn, tx, plan.Before, log);
        var schema = (await BackupWriter.TablesAsync(conn, tx, thumbnails: true)).ToDictionary(t => t.Name, t => t.Columns.ToHashSet());
        var tables = new Dictionary<string, BackupTable>(StringComparer.Ordinal);
        foreach (var t in preamble.Tables)
        {
            if (!schema.TryGetValue(t.Name, out var columns) || t.Columns.Length == 0 || !t.Columns.All(columns.Contains)
                || !tables.TryAdd(t.Name, t))
                throw new BackupException("backup.corrupt");
        }
        // Rows the migrations seeded give way to the backup's; foreign keys come back once every table is in.
        if (schema.Count > 0)
            await conn.ExecuteAsync($"TRUNCATE {string.Join(", ", schema.Keys.Select(n => "public." + BackupWriter.Ident(n)))} CASCADE", transaction: tx);
        var foreignKeys = (await conn.QueryAsync<(string Table, string Name, string Definition)>("""
            SELECT conrelid::regclass::text, quote_ident(conname), pg_get_constraintdef(oid)
            FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace
            """, transaction: tx)).ToList();
        foreach (var fk in foreignKeys)
            await conn.ExecuteAsync($"ALTER TABLE {fk.Table} DROP CONSTRAINT {fk.Name}", transaction: tx);

        var seen = new List<BackupItem>();
        var seenNames = new HashSet<(string, string)>();
        byte[]? key = null;
        var fileCount = 0;
        BackupManifest? manifest = null;
        while (await reader.NextAsync(ct) is { } record)
        {
            if (manifest is not null) throw new BackupException("backup.corrupt");   // nothing after the manifest
            var data = record.Data;
            switch (record.Kind)
            {
                case RecordKind.Table:
                {
                    if (!tables.TryGetValue(record.Name, out var t) || !seenNames.Add(("table", t.Name))) throw new BackupException("backup.corrupt");
                    var columns = string.Join(", ", t.Columns.Select(BackupWriter.Ident));
                    try
                    {
                        await using var copy = await conn.BeginRawBinaryCopyAsync(
                            $"COPY public.{BackupWriter.Ident(t.Name)} ({columns}) FROM STDIN (FORMAT binary)", ct);
                        await data.CopyToAsync(copy, ct);
                    }
                    catch (PostgresException ex)
                    {
                        log.LogWarning("Restore: table {Table} did not load: {Message}", t.Name, ex.MessageText);
                        throw new BackupException("backup.corrupt");
                    }
                    seen.Add(new BackupItem("table", t.Name, data.Digest.Bytes, data.Digest.Sha256));
                    break;
                }
                case RecordKind.Key:
                    if (record.Name != BackupRules.KeyName || key is not null) throw new BackupException("backup.corrupt");
                    key = await data.ReadAllAsync(1024, ct);
                    if (key.Length != 32) throw new BackupException("backup.corrupt");
                    seen.Add(new BackupItem("key", record.Name, data.Digest.Bytes, data.Digest.Sha256));
                    break;
                case RecordKind.File:
                {
                    string dest;
                    if (BackupRules.IsFileName(record.Name, out var fileId)) dest = Path.Combine(filesStage, Files.FileStorage.RelativePathFor(fileId));
                    else if (BackupRules.IsSiteIconName(record.Name, out var version, out var name)) dest = Path.Combine(iconStage, version, name);
                    else throw new BackupException("backup.corrupt");
                    if (!seenNames.Add(("file", record.Name))) throw new BackupException("backup.corrupt");
                    Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
                    await using (var f = new FileStream(dest, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, useAsync: true))
                        await data.CopyToAsync(f, ct);
                    seen.Add(new BackupItem("file", record.Name, data.Digest.Bytes, data.Digest.Sha256));
                    fileCount++;
                    break;
                }
                case RecordKind.Manifest:
                    manifest = Parse<BackupManifest>(await data.ReadAllAsync(MaxSmallRecord, ct));
                    break;
                default:
                    throw new BackupException("backup.corrupt");
            }
        }
        if (manifest is null) throw new BackupException("backup.corrupt");
        BackupRules.Verify(manifest, preamble, preambleDigest, seen);
        if (tables.Keys.Any(t => !seenNames.Contains(("table", t))) || key is null) throw new BackupException("backup.corrupt");

        try
        {
            foreach (var fk in foreignKeys)
                await conn.ExecuteAsync($"ALTER TABLE {fk.Table} ADD CONSTRAINT {fk.Name} {fk.Definition}", transaction: tx);
        }
        catch (PostgresException ex)
        {
            log.LogWarning("Restore: the data does not hold together: {Message}", ex.MessageText);
            throw new BackupException("backup.corrupt");
        }
        var sequences = (await conn.QueryAsync<string>("SELECT sequencename FROM pg_sequences WHERE schemaname = 'public'", transaction: tx)).ToHashSet();
        foreach (var s in manifest.Sequences ?? [])
            if (s.LastValue is { } v && sequences.Contains(s.Name))
                await conn.ExecuteAsync("SELECT setval(@seq::regclass, @v, true)", new { seq = "public." + BackupWriter.Ident(s.Name), v }, tx);

        // The schema as this app has it.
        await Data.DatabaseMigrator.ApplyAsync(conn, tx, plan.After, log);
        var admins = (await conn.QueryAsync<string>("SELECT username FROM users WHERE is_admin ORDER BY id", transaction: tx)).ToList();
        if (admins.Count == 0) throw new BackupException("backup.no_admin");
        await Admin.AdminEvents.AddAsync(conn, tx, Admin.AdminEvents.Restore, null, meta, new
        {
            siteName = preamble.SiteName, createdAt = preamble.CreatedAt, schemaVersion = preamble.SchemaVersion,
            appVersion = preamble.AppVersion, encrypted, files = fileCount, thumbnails = preamble.Thumbnails,
        });

        // Files and the key go in place last, then the transaction commits.
        MergeInto(filesStage, target.FilesRoot);
        MergeInto(iconStage, target.SiteIconRoot);
        if (target.KeyPath is { } keyPath) Security.SecretBox.WriteKeyFile(keyPath, key);
        else log.LogWarning("Restore: Secrets:Key is set, so the backup's key was not written; sealed settings open only if it is the same key");
        if (beforeCommit is not null) await beforeCommit();
        await tx.CommitAsync(ct);
        log.LogInformation("Restored a backup of {Site} from {CreatedAt} (schema {Schema}, {Files} files)",
            preamble.SiteName, preamble.CreatedAt, preamble.SchemaVersion, fileCount);
        return new RestoreResult(preamble.SiteName, preamble.CreatedAt, preamble.SchemaVersion, admins, fileCount, encrypted);
    }

    private static T Parse<T>(byte[] json) where T : class
    {
        try
        {
            return JsonSerializer.Deserialize<T>(json, BackupFormat.Json) ?? throw new BackupException("backup.corrupt");
        }
        catch (JsonException)
        {
            throw new BackupException("backup.corrupt");
        }
    }

    private static FileStream OwnerOnly(string path)
    {
        var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write, Options = FileOptions.Asynchronous, BufferSize = 81920 };
        if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        return new FileStream(path, options);
    }

    /// <summary>Moves every staged file to the same place under <paramref name="root"/> (same disk: renames).</summary>
    private static void MergeInto(string stage, string root)
    {
        if (!Directory.Exists(stage)) return;
        foreach (var src in Directory.EnumerateFiles(stage, "*", SearchOption.AllDirectories))
        {
            var dest = Path.Combine(root, Path.GetRelativePath(stage, src));
            Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
            File.Move(src, dest, overwrite: true);
        }
    }

    private void TryDelete(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); }
        catch (IOException e) { log.LogWarning(e, "Could not remove {Path}", path); }
    }

    private void TryDeleteDirectory(string path)
    {
        try { if (Directory.Exists(path)) Directory.Delete(path, recursive: true); }
        catch (IOException e) { log.LogWarning(e, "Could not remove {Path}", path); }
    }
}
