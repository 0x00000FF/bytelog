using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Bytelog.Api.Maintenance;

namespace Bytelog.Api.Tests;

public class BackupFormatTests
{
    private const string Password = "correct horse battery staple";

    /// <summary>A small backup as the writer lays it out: preamble, a table, a file, the manifest.</summary>
    private static async Task<byte[]> MakeAsync(bool encrypt, string password = Password, int dataSize = 5000)
    {
        var keys = BackupFormat.NewKeys(password);
        var header = BackupFormat.BuildHeader(keys, encrypt);
        var output = new MemoryStream();
        using var file = new MacStream(output, keys.MacKey);
        await file.WriteAsync(header);
        Stream payload = file;
        ChunkEncryptStream? chunks = encrypt ? new ChunkEncryptStream(file, keys.EncryptionKey, header) : null;
        if (chunks is not null) payload = chunks;
        var records = new RecordWriter(payload);
        var preamble = Preamble(encrypt);
        var pd = await records.WriteAsync(RecordKind.Preamble, "preamble", JsonSerializer.SerializeToUtf8Bytes(preamble, BackupFormat.Json), default);
        var table = await records.WriteAsync(RecordKind.Table, "users", Data(dataSize), default);
        var f = await records.WriteAsync(RecordKind.File, $"files/{Guid.Empty:N}", "hello"u8.ToArray(), default);
        var manifest = new BackupManifest(1, preamble.CreatedAt, "site", "1.0", "0001_a", ["0001_a"], true, encrypt, pd.Sha256,
            [new BackupItem("table", "users", table.Bytes, table.Sha256), new BackupItem("file", $"files/{Guid.Empty:N}", f.Bytes, f.Sha256)], [], []);
        await records.WriteAsync(RecordKind.Manifest, "manifest", JsonSerializer.SerializeToUtf8Bytes(manifest, BackupFormat.Json), default);
        if (chunks is not null)
        {
            await chunks.CompleteAsync();
            chunks.Dispose();
        }
        await file.WriteTrailerAsync(default);
        return output.ToArray();
    }

    private static BackupPreamble Preamble(bool encrypt) =>
        new(1, new DateTimeOffset(2026, 12, 19, 0, 0, 0, TimeSpan.Zero), "site", "1.0", "0001_a", ["0001_a"], true, encrypt,
            [new BackupTable("users", ["id", "username"])]);

    private static byte[] Data(int n)
    {
        var b = new byte[n];
        new Random(n).NextBytes(b);
        return b;
    }

    /// <summary>Both passes of a restore, without the database: HMAC, then records and manifest.</summary>
    private static async Task<List<(byte Kind, string Name, byte[] Data)>> ReadAsync(byte[] file, string password = Password)
    {
        var payload = new MemoryStream();
        var (header, raw, keys) = await BackupFormat.VerifyAsync(new MemoryStream(file), password, payload);
        payload.Position = 0;
        Stream s = header.Encryption is { } e ? new ChunkDecryptStream(payload, keys.EncryptionKey, raw, e.ChunkSize) : payload;
        var reader = new RecordReader(s);
        var list = new List<(byte, string, byte[])>();
        var seen = new List<BackupItem>();
        RecordDigest pd = default;
        BackupPreamble? preamble = null;
        BackupManifest? manifest = null;
        while (await reader.NextAsync(default) is { } r)
        {
            var bytes = await r.Data.ReadAllAsync(1 << 24, default);
            list.Add((r.Kind, r.Name, bytes));
            if (r.Kind == RecordKind.Preamble) (preamble, pd) = (JsonSerializer.Deserialize<BackupPreamble>(bytes, BackupFormat.Json), r.Data.Digest);
            else if (r.Kind == RecordKind.Manifest) manifest = JsonSerializer.Deserialize<BackupManifest>(bytes, BackupFormat.Json);
            else seen.Add(new BackupItem(r.Kind == RecordKind.Table ? "table" : "file", r.Name, r.Data.Digest.Bytes, r.Data.Digest.Sha256));
        }
        BackupRules.Verify(manifest!, preamble!, pd, seen);
        return list;
    }

    private static async Task<string> FailsWithAsync(byte[] file, string password = Password)
    {
        var e = await Assert.ThrowsAsync<BackupException>(() => ReadAsync(file, password));
        return e.Code;
    }

    private static int HeaderLength(byte[] file) => BackupFormat.FixedHeaderSize + (int)BinaryPrimitives.ReadUInt32BigEndian(file.AsSpan(10));

    // ---- round trips -------------------------------------------------------------------------------

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Round_trip(bool encrypt)
    {
        var file = await MakeAsync(encrypt, dataSize: 3 * BackupFormat.ChunkSize + 17);
        var records = await ReadAsync(file);
        Assert.Equal([RecordKind.Preamble, RecordKind.Table, RecordKind.File, RecordKind.Manifest], records.Select(r => r.Kind));
        Assert.Equal(Data(3 * BackupFormat.ChunkSize + 17), records[1].Data);
        Assert.Equal("hello"u8.ToArray(), records[2].Data);
        Assert.Equal(encrypt ? 1 : 0, file[9]);
        // The data is only readable in the clear when not encrypted.
        var needle = records[1].Data.AsSpan(1000, 64).ToArray();
        Assert.Equal(!encrypt, file.AsSpan().IndexOf(needle) >= 0);
    }

    [Fact]
    public async Task Trailer_is_the_tag_the_magic_and_the_length()
    {
        var file = await MakeAsync(encrypt: true);
        var trailer = file.AsSpan(file.Length - BackupFormat.TrailerSize);
        Assert.Equal(BackupFormat.TrailerSize, 64);
        Assert.True(trailer.Slice(48, 8).SequenceEqual("BYTELOGE"u8));
        Assert.Equal(file.Length - 64, BinaryPrimitives.ReadInt64BigEndian(trailer[56..]));
    }

    // ---- wrong password, tampering, truncation -----------------------------------------------------

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Wrong_password_is_refused_like_a_changed_file(bool encrypt)
    {
        var file = await MakeAsync(encrypt);
        Assert.Equal("backup.verification_failed", await FailsWithAsync(file, "not the password"));
        file[^70] ^= 1;
        Assert.Equal("backup.verification_failed", await FailsWithAsync(file, Password));
    }

    public enum Spot { HeaderJson, HeaderFlags, FirstChunk, MiddleChunk, LastChunk, Manifest, TrailerTag, TrailerMagic, TrailerLength }

    [Theory]
    [CombinatorialSpots]
    public async Task One_changed_byte_anywhere_fails_the_hmac(bool encrypt, Spot spot)
    {
        var file = await MakeAsync(encrypt, dataSize: 2 * BackupFormat.ChunkSize + 100);
        var h = HeaderLength(file);
        var end = file.Length - BackupFormat.TrailerSize;
        var at = spot switch
        {
            Spot.HeaderJson => BackupFormat.FixedHeaderSize + 10,
            Spot.HeaderFlags => 9,
            Spot.FirstChunk => h + 100,
            Spot.MiddleChunk => h + BackupFormat.ChunkSize + 500,
            Spot.LastChunk => end - 30,
            Spot.Manifest => file.AsSpan().LastIndexOf("preambleSha256"u8) is var i and >= 0 ? i + 3 : end - 30,
            Spot.TrailerTag => end + 5,
            Spot.TrailerMagic => end + 50,
            Spot.TrailerLength => end + 63,
            _ => throw new ArgumentOutOfRangeException(nameof(spot)),
        };
        var flipped = (byte[])file.Clone();
        flipped[at] ^= 0x01;
        Assert.Equal("backup.verification_failed", await FailsWithAsync(flipped));
    }

    [Fact]
    public async Task Changed_magic_or_version_is_not_read_at_all()
    {
        var file = await MakeAsync(encrypt: true);
        var a = (byte[])file.Clone();
        a[0] ^= 1;
        Assert.Equal("backup.not_a_backup", await FailsWithAsync(a));
        var b = (byte[])file.Clone();
        b[8] = 2;
        Assert.Equal("backup.unsupported_version", await FailsWithAsync(b));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Cut_or_lengthened_files_fail(bool encrypt)
    {
        var file = await MakeAsync(encrypt, dataSize: BackupFormat.ChunkSize + 100);
        foreach (var length in new[] { file.Length - 1, file.Length - BackupFormat.TrailerSize, file.Length - BackupFormat.TrailerSize - 1, file.Length / 2, HeaderLength(file) + 10 })
            Assert.Equal("backup.verification_failed", await FailsWithAsync(file[..length]));
        Assert.Equal("backup.verification_failed", await FailsWithAsync([.. file, 0]));
        Assert.Equal("backup.verification_failed", await FailsWithAsync([.. file, .. file.AsSpan(file.Length - 64)]));
    }

    [Fact]
    public async Task Swapped_chunks_fail_the_hmac_and_the_aad()
    {
        var file = await MakeAsync(encrypt: true, dataSize: 3 * BackupFormat.ChunkSize);
        var h = HeaderLength(file);
        var chunk = BackupFormat.ChunkHeaderSize + BackupFormat.ChunkSize + BackupFormat.TagSize;
        var swapped = (byte[])file.Clone();
        file.AsSpan(h, chunk).CopyTo(swapped.AsSpan(h + chunk));
        file.AsSpan(h + chunk, chunk).CopyTo(swapped.AsSpan(h));
        Assert.Equal("backup.verification_failed", await FailsWithAsync(swapped));

        // Without the HMAC (someone holding the MAC key), the chunks' AAD still catches the order.
        var payload = swapped.AsSpan(h, swapped.Length - h - BackupFormat.TrailerSize).ToArray();
        var keys = BackupFormat.KeysFor((await BackupFormat.ReadHeaderAsync(new MemoryStream(file))).Header, Password);
        var raw = file[..h];
        using var s = new ChunkDecryptStream(new MemoryStream(payload), keys.EncryptionKey, raw, BackupFormat.ChunkSize);
        var e = await Assert.ThrowsAsync<BackupException>(() => s.CopyToAsync(Stream.Null));
        Assert.Equal("backup.corrupt", e.Code);
    }

    [Fact]
    public async Task Without_the_last_chunk_the_payload_is_cut()
    {
        // The AAD's "last" flag: payload ending after a chunk that was not marked last.
        var file = await MakeAsync(encrypt: true, dataSize: 2 * BackupFormat.ChunkSize);
        var h = HeaderLength(file);
        var chunk = BackupFormat.ChunkHeaderSize + BackupFormat.ChunkSize + BackupFormat.TagSize;
        var keys = BackupFormat.KeysFor((await BackupFormat.ReadHeaderAsync(new MemoryStream(file))).Header, Password);
        using var s = new ChunkDecryptStream(new MemoryStream(file[h..(h + chunk)]), keys.EncryptionKey, file[..h], BackupFormat.ChunkSize);
        var e = await Assert.ThrowsAsync<BackupException>(() => s.CopyToAsync(Stream.Null));
        Assert.Equal("backup.truncated", e.Code);
    }

    // ---- keys ---------------------------------------------------------------------------------------

    [Fact]
    public void Keys_come_from_pbkdf2_sha384_100000_then_hkdf_with_two_labels()
    {
        var salt = RandomNumberGenerator.GetBytes(32);
        var keys = BackupFormat.DeriveKeys("비밀번호 pass", salt, 100_000);
        var master = Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes("비밀번호 pass".Normalize(NormalizationForm.FormC)), salt, 100_000, HashAlgorithmName.SHA384, 48);
        Assert.Equal(HKDF.Expand(HashAlgorithmName.SHA384, master, 32, "bytelog-backup/v1/enc"u8.ToArray()), keys.EncryptionKey);
        Assert.Equal(HKDF.Expand(HashAlgorithmName.SHA384, master, 48, "bytelog-backup/v1/mac"u8.ToArray()), keys.MacKey);
        Assert.Equal(32, keys.EncryptionKey.Length);
        Assert.Equal(48, keys.MacKey.Length);
        Assert.NotEqual(keys.EncryptionKey, keys.MacKey[..32]);
        Assert.NotEqual(master[..32], keys.EncryptionKey);
        Assert.NotEqual(master, keys.MacKey);
        // One iteration fewer is another key.
        Assert.NotEqual(keys.MacKey, BackupFormat.DeriveKeys("비밀번호 pass", salt, 99_999).MacKey);
    }

    [Fact]
    public async Task Header_records_the_kdf_iterations_salt_and_chunk_size()
    {
        var file = await MakeAsync(encrypt: true);
        var (header, _) = await BackupFormat.ReadHeaderAsync(new MemoryStream(file));
        Assert.Equal("PBKDF2-SHA384", header.Kdf.Name);
        Assert.Equal(100_000, header.Kdf.Iterations);
        Assert.True(Convert.FromBase64String(header.Kdf.Salt).Length >= 16);
        Assert.Equal("HMAC-SHA384", header.Mac);
        Assert.Equal(new BackupEncryption("AES-256-GCM", BackupFormat.ChunkSize), header.Encryption);
        var plain = await BackupFormat.ReadHeaderAsync(new MemoryStream(await MakeAsync(encrypt: false)));
        Assert.Null(plain.Header.Encryption);
        Assert.Equal(100_000, plain.Header.Kdf.Iterations);
    }

    [Fact]
    public async Task Fewer_iterations_than_the_format_says_are_refused()
    {
        var file = await MakeAsync(encrypt: true);
        var text = Encoding.UTF8.GetString(file, BackupFormat.FixedHeaderSize, HeaderLength(file) - BackupFormat.FixedHeaderSize);
        Assert.Contains("\"iterations\":100000", text);
        var weaker = Encoding.UTF8.GetBytes(text.Replace("\"iterations\":100000", "\"iterations\": 99999"));
        var forged = (byte[])file.Clone();
        weaker.CopyTo(forged, BackupFormat.FixedHeaderSize);
        Assert.Equal("backup.verification_failed", await FailsWithAsync(forged));
    }

    [Fact]
    public void Same_password_new_backup_new_salt_new_keys()
    {
        var a = BackupFormat.NewKeys(Password);
        var b = BackupFormat.NewKeys(Password);
        Assert.NotEqual(a.Salt, b.Salt);
        Assert.NotEqual(a.MacKey, b.MacKey);
        Assert.Equal(BackupFormat.Iterations, a.Iterations);
        Assert.Equal(a.MacKey, BackupFormat.DeriveKeys(Password, a.Salt, a.Iterations).MacKey);
    }

    // ---- manifest -----------------------------------------------------------------------------------

    private static (BackupManifest, BackupPreamble, RecordDigest, List<BackupItem>) Listed()
    {
        var p = Preamble(true);
        var pd = new RecordDigest(10, new string('a', 64));
        var items = new List<BackupItem> { new("table", "users", 5, new string('b', 64)), new("file", "files/x", 3, new string('c', 64)) };
        var m = new BackupManifest(1, p.CreatedAt, "site", "1.0", "0001_a", ["0001_a"], true, true, pd.Sha256, [.. items], [], []);
        return (m, p, pd, items);
    }

    [Fact]
    public void Manifest_that_matches_passes()
    {
        var (m, p, pd, items) = Listed();
        BackupRules.Verify(m, p, pd, items);
    }

    [Fact]
    public void Manifest_hash_mismatches_are_caught()
    {
        var (m, p, pd, items) = Listed();
        Assert.Throws<BackupException>(() => BackupRules.Verify(m, p, pd, [items[0], items[1] with { Sha256 = new string('d', 64) }]));
        Assert.Throws<BackupException>(() => BackupRules.Verify(m, p, pd, [items[0], items[1] with { Bytes = 4 }]));
        Assert.Throws<BackupException>(() => BackupRules.Verify(m, p, pd, [items[0]]));                               // one missing
        Assert.Throws<BackupException>(() => BackupRules.Verify(m, p, pd, [.. items, new("file", "files/y", 1, "")]));  // one extra
        Assert.Throws<BackupException>(() => BackupRules.Verify(m, p, pd with { Sha256 = new string('e', 64) }, items));
        Assert.Throws<BackupException>(() => BackupRules.Verify(m with { SchemaVersion = "0002_b" }, p, pd, items));
    }

    // ---- schema versions ----------------------------------------------------------------------------

    private static readonly string[] App = ["0001_initial", "0002_categories", "0003_search"];

    [Fact]
    public void Older_backup_builds_its_schema_then_applies_the_rest()
    {
        var plan = BackupRules.Plan(["0001_initial", "0002_categories"], App);
        Assert.Equal(["0001_initial", "0002_categories"], plan.Before);
        Assert.Equal(["0003_search"], plan.After);
        var same = BackupRules.Plan(App, App);
        Assert.Equal(App, same.Before);
        Assert.Empty(same.After);
    }

    [Fact]
    public void Newer_backup_is_refused()
    {
        var e = Assert.Throws<BackupException>(() => BackupRules.Plan([.. App, "0004_future"], App));
        Assert.Equal("backup.schema_newer|0004_future|0003_search", e.Code);
    }

    [Theory]
    [InlineData("")]
    [InlineData("0001_initial,0003_search")]          // a gap
    [InlineData("0002_categories")]                   // not from the start
    [InlineData("0001_initial,0002_renamed")]         // a migration this app never had, not newer
    public void Unmatched_history_is_refused(string backup)
    {
        var versions = backup.Split(',', StringSplitOptions.RemoveEmptyEntries);
        var e = Assert.Throws<BackupException>(() => BackupRules.Plan(versions, App));
        Assert.Equal("backup.schema_unknown", e.Code);
    }

    [Fact]
    public void The_app_schema_version_is_the_newest_migration()
    {
        var versions = Bytelog.Api.Data.DatabaseMigrator.Scripts.Select(s => s.Version).ToList();
        Assert.Equal(versions.Order(StringComparer.Ordinal), versions);
        Assert.Equal(versions[^1], Bytelog.Api.Data.DatabaseMigrator.LatestVersion);
        Assert.Equal("0027_admin_events", versions.Single(v => v.StartsWith("0027", StringComparison.Ordinal)));
    }

    [Theory]
    [InlineData("files/0123456789abcdef0123456789abcdef", true)]
    [InlineData("files/../../etc/passwd", false)]
    [InlineData("files/0123456789ABCDEF0123456789ABCDEF", false)]
    [InlineData("site-icon/0123456789abcdef/icon-32.png", true)]
    [InlineData("site-icon/0123456789abcdef/../x", false)]
    [InlineData("site-icon/../icon-32.png", false)]
    public void Record_names_cannot_leave_their_folder(string name, bool ok)
    {
        Assert.Equal(ok, BackupRules.IsFileName(name, out _) || BackupRules.IsSiteIconName(name, out _, out _));
    }
}

/// <summary>Every <see cref="BackupFormatTests.Spot"/>, encrypted and not.</summary>
public sealed class CombinatorialSpotsAttribute : Xunit.Sdk.DataAttribute
{
    public override IEnumerable<object[]> GetData(System.Reflection.MethodInfo testMethod) =>
        from encrypt in new[] { true, false }
        from spot in Enum.GetValues<BackupFormatTests.Spot>()
        select new object[] { encrypt, spot };
}
