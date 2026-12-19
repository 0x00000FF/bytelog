using System.Reflection;
using System.Text.Json;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Maintenance;

/// <summary>
/// Makes a backup of the whole site straight into a stream (the download), never into memory or a
/// temporary file: the database table by table (COPY … TO STDOUT, binary, from one snapshot), the secret
/// key, the site icon and the uploads.
/// </summary>
public sealed class BackupWriter(
    NpgsqlDataSource db, Files.FileStorage files, Security.SecretBox secrets, IConfiguration config, IWebHostEnvironment env,
    ILogger<BackupWriter> log)
{
    /// <summary>Caches the site makes again by itself: never in a backup.</summary>
    internal static readonly string[] AlwaysLeftOut = ["schema_migrations", "link_previews", "code_embeds"];

    /// <summary>Post thumbnails: made again from the posts after a restore, at some cost, so the admin chooses.</summary>
    internal const string ThumbnailTable = "entry_thumbnails";

    internal static bool Includes(string table, bool thumbnails) =>
        !AlwaysLeftOut.Contains(table) && (thumbnails || table != ThumbnailTable);

    public static string AppVersion =>
        typeof(BackupWriter).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] ?? "0";

    /// <summary>About how many bytes a backup will be: the tables' data, the uploads and the icon.</summary>
    public async Task<long> EstimateAsync(bool thumbnails, CancellationToken ct = default)
    {
        await using var conn = await db.OpenConnectionAsync(ct);
        var tables = await conn.QueryAsync<(string Name, long Bytes)>("""
            SELECT c.relname, pg_table_size(c.oid)
            FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
            """);
        var uploads = await conn.ExecuteScalarAsync<long>("SELECT coalesce(sum(size_bytes), 0)::bigint FROM files");
        return tables.Where(t => Includes(t.Name, thumbnails)).Sum(t => t.Bytes) + uploads + 64 * 1024;
    }

    /// <param name="keys">From the backup password: the HMAC always, the encryption when <paramref name="encrypt"/>.</param>
    /// <param name="progress">Bytes written so far.</param>
    public async Task WriteAsync(Stream output, BackupKeys keys, bool encrypt, bool thumbnails, Action<long>? progress, CancellationToken ct)
    {
        var header = BackupFormat.BuildHeader(keys, encrypt);
        using var file = new MacStream(output, keys.MacKey, progress);
        await file.WriteAsync(header, ct);
        Stream payload = file;
        ChunkEncryptStream? chunks = null;
        if (encrypt) payload = chunks = new ChunkEncryptStream(file, keys.EncryptionKey, header);
        try
        {
            var records = new RecordWriter(payload);
            var items = new List<BackupItem>();
            var createdAt = DateTimeOffset.UtcNow;

            // ---- the database, from one snapshot ----
            await using var conn = await db.OpenConnectionAsync(ct);
            await using var tx = await conn.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, ct);
            await conn.ExecuteAsync("SET TRANSACTION READ ONLY", transaction: tx);
            var migrations = (await conn.QueryAsync<string>("SELECT version FROM schema_migrations ORDER BY version", transaction: tx)).ToArray();
            var siteName = await conn.ExecuteScalarAsync<string?>(
                "SELECT value->>'name' FROM site_settings WHERE key = 'site'", transaction: tx) ?? "bytelog";
            var tables = await TablesAsync(conn, tx, thumbnails);
            var preamble = new BackupPreamble(BackupFormat.FormatVersion, createdAt, siteName, AppVersion, migrations[^1], migrations,
                thumbnails, encrypt, tables);
            var preambleDigest = await records.WriteAsync(RecordKind.Preamble, "preamble",
                JsonSerializer.SerializeToUtf8Bytes(preamble, BackupFormat.Json), ct);

            foreach (var t in tables)
            {
                var columns = string.Join(", ", t.Columns.Select(Ident));
                await using var copy = await conn.BeginRawBinaryCopyAsync($"COPY public.{Ident(t.Name)} ({columns}) TO STDOUT (FORMAT binary)", ct);
                var digest = await records.WriteAsync(RecordKind.Table, t.Name, copy, ct);
                items.Add(new BackupItem("table", t.Name, digest.Bytes, digest.Sha256));
            }
            var sequences = (await conn.QueryAsync<(string Name, long? LastValue)>(
                "SELECT sequencename, last_value FROM pg_sequences WHERE schemaname = 'public' ORDER BY sequencename", transaction: tx))
                .Select(s => new BackupSequence(s.Name, s.LastValue)).ToArray();
            var uploads = (await conn.QueryAsync<Guid>("SELECT id FROM files ORDER BY created_at, id", transaction: tx)).ToList();
            var iconVersion = await conn.ExecuteScalarAsync<string?>(
                "SELECT value->>'version' FROM site_settings WHERE key = 'icon'", transaction: tx);
            await tx.CommitAsync(ct);
            await conn.CloseAsync();

            // ---- the key that opens the sealed settings ----
            var keyDigest = await records.WriteAsync(RecordKind.Key, BackupRules.KeyName, secrets.ExportKey(), ct);
            items.Add(new BackupItem("key", BackupRules.KeyName, keyDigest.Bytes, keyDigest.Sha256));

            // ---- files: the site icon in use, then the uploads ----
            if (Settings.SiteIconStore.IsVersion(iconVersion))
            {
                var dir = Path.Combine(Settings.SiteIconStore.RootOf(config, env), iconVersion!);
                foreach (var name in Settings.SiteIconImages.Names)
                {
                    var path = Path.Combine(dir, name);
                    if (!File.Exists(path)) continue;
                    await using var f = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, useAsync: true);
                    var record = $"site-icon/{iconVersion}/{name}";
                    var digest = await records.WriteAsync(RecordKind.File, record, f, ct);
                    items.Add(new BackupItem("file", record, digest.Bytes, digest.Sha256));
                }
            }
            var missing = new List<string>();
            foreach (var id in uploads)
            {
                var record = $"files/{id:N}";
                await using var f = files.OpenRead(id);
                if (f is null)
                {
                    missing.Add(record);
                    continue;
                }
                var digest = await records.WriteAsync(RecordKind.File, record, f, ct);
                items.Add(new BackupItem("file", record, digest.Bytes, digest.Sha256));
            }
            if (missing.Count > 0) log.LogWarning("Backup: {Count} uploads listed in the database are not on disk", missing.Count);

            var manifest = new BackupManifest(preamble.Format, createdAt, siteName, preamble.AppVersion, preamble.SchemaVersion, migrations,
                thumbnails, encrypt, preambleDigest.Sha256, [.. items], sequences, [.. missing]);
            await records.WriteAsync(RecordKind.Manifest, "manifest", JsonSerializer.SerializeToUtf8Bytes(manifest, BackupFormat.Json), ct);
            if (chunks is not null) await chunks.CompleteAsync(ct);
            await file.WriteTrailerAsync(ct);
        }
        finally
        {
            chunks?.Dispose();
        }
    }

    /// <summary>The site's tables, in name order, with their stored columns (generated ones are made again on restore).</summary>
    internal static async Task<BackupTable[]> TablesAsync(NpgsqlConnection conn, NpgsqlTransaction? tx, bool thumbnails)
    {
        var rows = await conn.QueryAsync<(string Table, string Column)>("""
            SELECT c.relname, a.attname
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
            ORDER BY c.relname, a.attnum
            """, transaction: tx);
        return [.. rows.GroupBy(r => r.Table)
            .Where(g => Includes(g.Key, thumbnails))
            .Select(g => new BackupTable(g.Key, [.. g.Select(r => r.Column)]))];
    }

    internal static string Ident(string name) => "\"" + name.Replace("\"", "\"\"") + "\"";
}
