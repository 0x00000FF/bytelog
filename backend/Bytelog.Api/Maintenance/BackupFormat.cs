using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Bytelog.Api.Maintenance;

/// <summary>A backup that cannot be read or restored; the message is an error code for the UI.</summary>
public sealed class BackupException(string code) : Exception(code)
{
    public string Code => Message;
}

/// <summary>How the keys come from the backup password: the header's KDF part.</summary>
/// <param name="Salt">Base64.</param>
public sealed record BackupKdf(string Name, int Iterations, string Salt);

/// <summary>How the payload is encrypted, when it is.</summary>
public sealed record BackupEncryption(string Cipher, int ChunkSize);

/// <summary>The header's JSON. <see cref="Encryption"/> is null for a backup kept in the clear (still under the HMAC).</summary>
public sealed record BackupHeader(BackupKdf Kdf, string Mac, BackupEncryption? Encryption);

/// <summary>
/// The two keys a backup password gives, never the same: PBKDF2-SHA384 makes a master key, and
/// HKDF-SHA384 expands it with a different label for each use. The master key itself is used for nothing.
/// </summary>
public sealed record BackupKeys(byte[] EncryptionKey, byte[] MacKey, byte[] Salt, int Iterations);

/// <summary>
/// The <c>.bytelog-backup</c> file (format 1). Integers are big-endian.
/// <code>
/// file    = header | payload | trailer
/// header  = magic "BYTELOGB" (8) | format version (1) = 1 | flags (1, bit 0: encrypted) | JSON length (4)
///           | JSON { kdf: { name, iterations, salt }, mac, encryption: { cipher, chunkSize } | null }
/// payload = records as they are, or (encrypted) cut into chunks:
/// chunk   = flags (1, bit 0: last) | length (4) | nonce (12, random) | ciphertext (length) | tag (16)
/// trailer = HMAC tag (48) | "BYTELOGE" (8) | length of header + payload (8)          — 64 bytes
/// master  = PBKDF2-HMAC-SHA384(password NFC UTF-8, salt, iterations) → 48 bytes
/// encKey  = HKDF-Expand-SHA384(master, "bytelog-backup/v1/enc", 32)   AES-256-GCM
/// macKey  = HKDF-Expand-SHA384(master, "bytelog-backup/v1/mac", 48)   HMAC-SHA384
/// tag     = HMAC-SHA384(macKey, header | payload | length (8))         the bytes as written, ciphertext when encrypted
/// aad     = "bytelog-backup:v1" | SHA-256(header) | chunk index (8) | last (1)
/// record  = kind (1) | name length (2) | name (UTF-8) | (segment length (4) | bytes)* | 0 (4)
/// </code>
/// The HMAC covers every byte up to the trailer, so a changed, dropped, added or moved byte anywhere
/// (header, chunks, manifest, the trailer's tag or length) fails the check, and so does the wrong password;
/// a restore checks it over the whole file before it reads anything. The password is needed even when
/// the payload is not encrypted: it is what keeps the HMAC key secret. The chunks' AAD binds each one to
/// the header, its place and whether it ends the payload. The first record is the preamble (schema
/// version, tables), the last the manifest with every record's SHA-256.
/// </summary>
public static class BackupFormat
{
    public static ReadOnlySpan<byte> Magic => "BYTELOGB"u8;
    public static ReadOnlySpan<byte> TrailerMagic => "BYTELOGE"u8;
    public const byte FormatVersion = 1;
    public const string FileExtension = ".bytelog-backup";
    public const string Cipher = "AES-256-GCM";
    public const string Kdf = "PBKDF2-SHA384";
    public const string Mac = "HMAC-SHA384";
    public const int Iterations = 100_000;
    public const int SaltSize = 32;
    public const int ChunkSize = 1 << 20;
    public const int MinPasswordLength = 8;
    public const int MaxPasswordLength = 256;
    public const int MacSize = 48;
    public const int TrailerSize = MacSize + 8 + 8;

    internal const int NonceSize = 12;
    internal const int TagSize = 16;
    internal const int ChunkHeaderSize = 1 + 4 + NonceSize;
    internal const int FixedHeaderSize = 8 + 1 + 1 + 4;
    private const int MaxHeaderLength = 64 * 1024;
    private const int MaxIterations = 10_000_000;
    private const int MaxChunkSize = 16 << 20;
    private static ReadOnlySpan<byte> AadLabel => "bytelog-backup:v1"u8;
    internal static readonly byte[] EncryptionInfo = "bytelog-backup/v1/enc"u8.ToArray();
    internal static readonly byte[] MacInfo = "bytelog-backup/v1/mac"u8.ToArray();

    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.Never,
    };

    /// <summary>Keys for a new backup: a random salt, the format's KDF and iteration count.</summary>
    public static BackupKeys NewKeys(string password)
    {
        var salt = RandomNumberGenerator.GetBytes(SaltSize);
        return DeriveKeys(password, salt, Iterations);
    }

    /// <summary>
    /// PBKDF2-HMAC-SHA384 over the NFC form of the password (the same keys type the same bytes on any
    /// system) gives the master key; HKDF-SHA384 expands it into the encryption and HMAC keys.
    /// </summary>
    public static BackupKeys DeriveKeys(string password, byte[] salt, int iterations)
    {
        var master = Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(password.Normalize(NormalizationForm.FormC)), salt, iterations,
            HashAlgorithmName.SHA384, 48);
        try
        {
            return new BackupKeys(
                HKDF.Expand(HashAlgorithmName.SHA384, master, 32, EncryptionInfo),
                HKDF.Expand(HashAlgorithmName.SHA384, master, MacSize, MacInfo),
                salt, iterations);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(master);
        }
    }

    /// <summary>The header bytes, magic through JSON.</summary>
    public static byte[] BuildHeader(BackupKeys keys, bool encrypt)
    {
        var header = new BackupHeader(new BackupKdf(Kdf, keys.Iterations, Convert.ToBase64String(keys.Salt)), Mac,
            encrypt ? new BackupEncryption(Cipher, ChunkSize) : null);
        var json = JsonSerializer.SerializeToUtf8Bytes(header, Json);
        var bytes = new byte[FixedHeaderSize + json.Length];
        Magic.CopyTo(bytes);
        bytes[Magic.Length] = FormatVersion;
        bytes[Magic.Length + 1] = encrypt ? (byte)1 : (byte)0;
        BinaryPrimitives.WriteUInt32BigEndian(bytes.AsSpan(Magic.Length + 2), (uint)json.Length);
        json.CopyTo(bytes.AsSpan(FixedHeaderSize));
        return bytes;
    }

    /// <summary>
    /// Reads the header and checks it can be acted on; returns it with its raw bytes. Anything wrong past
    /// the magic and version is <c>backup.verification_failed</c>: the HMAC has not been checked yet, and a
    /// damaged header must say no more than a wrong password would.
    /// </summary>
    public static async Task<(BackupHeader Header, byte[] Raw)> ReadHeaderAsync(Stream input, CancellationToken ct = default)
    {
        var fixedPart = new byte[FixedHeaderSize];
        if (await input.ReadAtLeastAsync(fixedPart, fixedPart.Length, throwOnEndOfStream: false, ct) < fixedPart.Length
            || !fixedPart.AsSpan(0, Magic.Length).SequenceEqual(Magic))
            throw new BackupException("backup.not_a_backup");
        if (fixedPart[Magic.Length] != FormatVersion) throw new BackupException("backup.unsupported_version");
        var fail = new BackupException("backup.verification_failed");
        var flags = fixedPart[Magic.Length + 1];
        var length = BinaryPrimitives.ReadUInt32BigEndian(fixedPart.AsSpan(Magic.Length + 2));
        if ((flags & ~1) != 0 || length is 0 or > MaxHeaderLength) throw fail;
        var raw = new byte[fixedPart.Length + length];
        fixedPart.CopyTo(raw, 0);
        if (await input.ReadAtLeastAsync(raw.AsMemory(fixedPart.Length), (int)length, throwOnEndOfStream: false, ct) < length) throw fail;

        BackupHeader? header;
        try { header = JsonSerializer.Deserialize<BackupHeader>(raw.AsSpan(fixedPart.Length), Json); }
        catch (JsonException) { throw fail; }
        if (header?.Kdf is not { } kdf || header.Mac != Mac || (header.Encryption is not null) != ((flags & 1) == 1)) throw fail;
        byte[] salt;
        try { salt = Convert.FromBase64String(kdf.Salt ?? ""); }
        catch (FormatException) { throw fail; }
        if (kdf.Name != Kdf || kdf.Iterations is < Iterations or > MaxIterations || salt.Length is < 16 or > 64) throw fail;
        if (header.Encryption is { } e && (e.Cipher != Cipher || e.ChunkSize is < 1024 or > MaxChunkSize)) throw fail;
        return (header, raw);
    }

    /// <summary>The keys the header's KDF gives for this password.</summary>
    public static BackupKeys KeysFor(BackupHeader header, string password) =>
        DeriveKeys(password, Convert.FromBase64String(header.Kdf.Salt), header.Kdf.Iterations);

    /// <summary>
    /// The restore's first pass: reads the whole file once, checking the HMAC, and copies the payload (the
    /// bytes between header and trailer) to <paramref name="payloadCopy"/> as it goes. Nothing in the file is
    /// trusted until this returns. A wrong password and a changed file give the same answer,
    /// <c>backup.verification_failed</c>.
    /// </summary>
    public static async Task<(BackupHeader Header, byte[] Raw, BackupKeys Keys)> VerifyAsync(
        Stream input, string password, Stream payloadCopy, CancellationToken ct = default)
    {
        var (header, raw) = await ReadHeaderAsync(input, ct);
        var keys = KeysFor(header, password);
        using var mac = IncrementalHash.CreateHMAC(HashAlgorithmName.SHA384, keys.MacKey);
        mac.AppendData(raw);

        // Everything but the last TrailerSize bytes seen so far is payload; those may be the trailer.
        var buffer = new byte[81920 + TrailerSize];
        var held = 0;
        long payload = 0;
        int n;
        while ((n = await input.ReadAsync(buffer.AsMemory(held, buffer.Length - held), ct)) > 0)
        {
            held += n;
            var release = held - TrailerSize;
            if (release <= 0) continue;
            mac.AppendData(buffer, 0, release);
            await payloadCopy.WriteAsync(buffer.AsMemory(0, release), ct);
            payload += release;
            Buffer.BlockCopy(buffer, release, buffer, 0, TrailerSize);
            held = TrailerSize;
        }
        var fail = new BackupException("backup.verification_failed");
        if (held < TrailerSize) throw fail;

        var trailer = buffer.AsSpan(0, TrailerSize);
        var total = raw.LongLength + payload;
        Span<byte> length = stackalloc byte[8];
        BinaryPrimitives.WriteInt64BigEndian(length, total);
        mac.AppendData(length);
        var expected = mac.GetHashAndReset();
        // Compared whole and in constant time; the magic and length are checked too, but only after the tag.
        var ok = CryptographicOperations.FixedTimeEquals(expected, trailer[..MacSize])
            & trailer.Slice(MacSize, 8).SequenceEqual(TrailerMagic)
            & trailer[(MacSize + 8)..].SequenceEqual(length);
        if (!ok) throw fail;
        await payloadCopy.FlushAsync(ct);
        return (header, raw, keys);
    }

    internal static void Aad(Span<byte> aad, ReadOnlySpan<byte> headerHash, long index, bool last)
    {
        AadLabel.CopyTo(aad);
        headerHash.CopyTo(aad[AadLabel.Length..]);
        BinaryPrimitives.WriteInt64BigEndian(aad[(AadLabel.Length + 32)..], index);
        aad[AadLabel.Length + 40] = last ? (byte)1 : (byte)0;
    }

    internal static int AadSize => AadLabel.Length + 32 + 8 + 1;
}

/// <summary>
/// The file as it is written: HMACs and counts every byte on its way out, and appends the trailer
/// (tag, magic, length) at the end.
/// </summary>
internal sealed class MacStream(Stream inner, byte[] macKey, Action<long>? onProgress = null) : Stream
{
    private readonly IncrementalHash _mac = IncrementalHash.CreateHMAC(HashAlgorithmName.SHA384, macKey);

    public long Count { get; private set; }

    public override async ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken ct = default)
    {
        _mac.AppendData(buffer.Span);
        await inner.WriteAsync(buffer, ct);
        Count += buffer.Length;
        onProgress?.Invoke(Count);
    }

    public async Task WriteTrailerAsync(CancellationToken ct)
    {
        var trailer = new byte[BackupFormat.TrailerSize];
        BinaryPrimitives.WriteInt64BigEndian(trailer.AsSpan(BackupFormat.MacSize + 8), Count);
        _mac.AppendData(trailer.AsSpan(BackupFormat.MacSize + 8, 8));
        _mac.GetHashAndReset().CopyTo(trailer, 0);
        BackupFormat.TrailerMagic.CopyTo(trailer.AsSpan(BackupFormat.MacSize));
        await inner.WriteAsync(trailer, ct);
        onProgress?.Invoke(Count + trailer.Length);
        await inner.FlushAsync(ct);
    }

    public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken ct) => WriteAsync(buffer.AsMemory(offset, count), ct).AsTask();
    public override void Write(byte[] buffer, int offset, int count) => WriteAsync(buffer, offset, count).GetAwaiter().GetResult();
    public override Task FlushAsync(CancellationToken ct) => inner.FlushAsync(ct);
    public override void Flush() => inner.Flush();

    protected override void Dispose(bool disposing)
    {
        if (disposing) _mac.Dispose();
        base.Dispose(disposing);
    }

    public override bool CanRead => false;
    public override bool CanSeek => false;
    public override bool CanWrite => true;
    public override long Length => throw new NotSupportedException();
    public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
    public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
}

/// <summary>Encrypts what is written to it into chunks; <see cref="CompleteAsync"/> writes the last one.</summary>
internal sealed class ChunkEncryptStream : Stream
{
    private readonly Stream _inner;
    private readonly AesGcm _gcm;
    private readonly byte[] _headerHash;
    private readonly byte[] _buffer;
    private readonly byte[] _out;
    private int _filled;
    private long _index;
    private bool _completed;

    public ChunkEncryptStream(Stream inner, byte[] key, byte[] header, int chunkSize = BackupFormat.ChunkSize)
    {
        _inner = inner;
        _gcm = new AesGcm(key, BackupFormat.TagSize);
        _headerHash = SHA256.HashData(header);
        _buffer = new byte[chunkSize];
        _out = new byte[BackupFormat.ChunkHeaderSize + chunkSize + BackupFormat.TagSize];
    }

    public override async ValueTask WriteAsync(ReadOnlyMemory<byte> data, CancellationToken ct = default)
    {
        if (_completed) throw new InvalidOperationException("Completed.");
        while (data.Length > 0)
        {
            // A full chunk goes out only once more data comes: the last chunk is the one CompleteAsync writes.
            if (_filled == _buffer.Length) await EmitAsync(last: false, ct);
            var n = Math.Min(data.Length, _buffer.Length - _filled);
            data.Span[..n].CopyTo(_buffer.AsSpan(_filled));
            _filled += n;
            data = data[n..];
        }
    }

    public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken ct) =>
        WriteAsync(buffer.AsMemory(offset, count), ct).AsTask();

    public override void Write(byte[] buffer, int offset, int count) => WriteAsync(buffer, offset, count).GetAwaiter().GetResult();

    public async Task CompleteAsync(CancellationToken ct = default)
    {
        if (_completed) return;
        await EmitAsync(last: true, ct);
        _completed = true;
        await _inner.FlushAsync(ct);
    }

    private async Task EmitAsync(bool last, CancellationToken ct)
    {
        var length = _filled;
        _out[0] = last ? (byte)1 : (byte)0;
        BinaryPrimitives.WriteUInt32BigEndian(_out.AsSpan(1), (uint)length);
        var nonce = _out.AsSpan(5, BackupFormat.NonceSize);
        RandomNumberGenerator.Fill(nonce);
        Span<byte> aad = stackalloc byte[BackupFormat.AadSize];
        BackupFormat.Aad(aad, _headerHash, _index, last);
        _gcm.Encrypt(nonce, _buffer.AsSpan(0, length), _out.AsSpan(BackupFormat.ChunkHeaderSize, length),
            _out.AsSpan(BackupFormat.ChunkHeaderSize + length, BackupFormat.TagSize), aad);
        await _inner.WriteAsync(_out.AsMemory(0, BackupFormat.ChunkHeaderSize + length + BackupFormat.TagSize), ct);
        _index++;
        _filled = 0;
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) _gcm.Dispose();
        base.Dispose(disposing);
    }

    public override bool CanRead => false;
    public override bool CanSeek => false;
    public override bool CanWrite => true;
    public override long Length => throw new NotSupportedException();
    public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
    public override void Flush() { }
    public override Task FlushAsync(CancellationToken ct) => Task.CompletedTask;
    public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
}

/// <summary>
/// Opens chunks as they are read (after the HMAC has passed, so a chunk that does not open is a fault).
/// The payload must end right after the last chunk, and only there.
/// </summary>
internal sealed class ChunkDecryptStream : Stream
{
    private readonly Stream _inner;
    private readonly AesGcm _gcm;
    private readonly byte[] _headerHash;
    private readonly int _chunkSize;
    private readonly byte[] _in;
    private readonly byte[] _plain;
    private int _pos;
    private int _len;
    private long _index;
    private bool _last;

    public ChunkDecryptStream(Stream inner, byte[] key, byte[] header, int chunkSize)
    {
        _inner = inner;
        _gcm = new AesGcm(key, BackupFormat.TagSize);
        _headerHash = SHA256.HashData(header);
        _chunkSize = chunkSize;
        _in = new byte[BackupFormat.ChunkHeaderSize + chunkSize + BackupFormat.TagSize];
        _plain = new byte[chunkSize];
    }

    public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
    {
        while (_pos == _len)
        {
            if (_last)
            {
                if (await _inner.ReadAsync(_in.AsMemory(0, 1), ct) > 0) throw new BackupException("backup.corrupt");
                return 0;
            }
            await NextChunkAsync(ct);
        }
        var n = Math.Min(buffer.Length, _len - _pos);
        _plain.AsMemory(_pos, n).CopyTo(buffer);
        _pos += n;
        return n;
    }

    private async Task NextChunkAsync(CancellationToken ct)
    {
        if (await _inner.ReadAtLeastAsync(_in.AsMemory(0, BackupFormat.ChunkHeaderSize), BackupFormat.ChunkHeaderSize, false, ct)
            < BackupFormat.ChunkHeaderSize)
            throw new BackupException("backup.truncated");
        var flags = _in[0];
        var length = BinaryPrimitives.ReadUInt32BigEndian(_in.AsSpan(1));
        if ((flags & ~1) != 0 || length > _chunkSize) throw new BackupException("backup.corrupt");
        var body = (int)length + BackupFormat.TagSize;
        if (await _inner.ReadAtLeastAsync(_in.AsMemory(BackupFormat.ChunkHeaderSize, body), body, false, ct) < body)
            throw new BackupException("backup.truncated");
        var last = (flags & 1) == 1;
        Span<byte> aad = stackalloc byte[BackupFormat.AadSize];
        BackupFormat.Aad(aad, _headerHash, _index, last);
        try
        {
            _gcm.Decrypt(_in.AsSpan(5, BackupFormat.NonceSize), _in.AsSpan(BackupFormat.ChunkHeaderSize, (int)length),
                _in.AsSpan(BackupFormat.ChunkHeaderSize + (int)length, BackupFormat.TagSize), _plain.AsSpan(0, (int)length), aad);
        }
        catch (AuthenticationTagMismatchException)
        {
            throw new BackupException("backup.corrupt");
        }
        (_pos, _len, _last) = (0, (int)length, last);
        _index++;
    }

    public override int Read(byte[] buffer, int offset, int count) => ReadAsync(buffer.AsMemory(offset, count)).AsTask().GetAwaiter().GetResult();
    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken ct) => ReadAsync(buffer.AsMemory(offset, count), ct).AsTask();

    protected override void Dispose(bool disposing)
    {
        if (disposing) _gcm.Dispose();
        base.Dispose(disposing);
    }

    public override bool CanRead => true;
    public override bool CanSeek => false;
    public override bool CanWrite => false;
    public override long Length => throw new NotSupportedException();
    public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
    public override void Flush() { }
    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
}

/// <summary>What one record held: its size and SHA-256 (hex), as the manifest lists them.</summary>
public readonly record struct RecordDigest(long Bytes, string Sha256);

/// <summary>Kinds of record.</summary>
internal static class RecordKind
{
    public const byte Preamble = (byte)'P';
    public const byte Table = (byte)'T';
    public const byte Key = (byte)'K';
    public const byte File = (byte)'F';
    public const byte Manifest = (byte)'M';
}

/// <summary>Writes records: their data in segments, hashed on the way.</summary>
internal sealed class RecordWriter(Stream payload)
{
    private const int SegmentSize = 256 * 1024;
    private readonly byte[] _buffer = new byte[4 + SegmentSize];

    public async Task<RecordDigest> WriteAsync(byte kind, string name, Stream data, CancellationToken ct)
    {
        await BeginAsync(kind, name, ct);
        using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        long total = 0;
        int n;
        while ((n = await data.ReadAsync(_buffer.AsMemory(4, SegmentSize), ct)) > 0)
        {
            BinaryPrimitives.WriteUInt32BigEndian(_buffer, (uint)n);
            sha.AppendData(_buffer, 4, n);
            await payload.WriteAsync(_buffer.AsMemory(0, 4 + n), ct);
            total += n;
        }
        await EndAsync(ct);
        return new RecordDigest(total, Convert.ToHexStringLower(sha.GetHashAndReset()));
    }

    public Task<RecordDigest> WriteAsync(byte kind, string name, ReadOnlyMemory<byte> data, CancellationToken ct) =>
        WriteAsync(kind, name, new MemoryStream(data.ToArray(), writable: false), ct);

    private async Task BeginAsync(byte kind, string name, CancellationToken ct)
    {
        var nameBytes = Encoding.UTF8.GetBytes(name);
        if (nameBytes.Length > ushort.MaxValue) throw new ArgumentException("Name too long.", nameof(name));
        var head = new byte[3 + nameBytes.Length];
        head[0] = kind;
        BinaryPrimitives.WriteUInt16BigEndian(head.AsSpan(1), (ushort)nameBytes.Length);
        nameBytes.CopyTo(head, 3);
        await payload.WriteAsync(head, ct);
    }

    private ValueTask EndAsync(CancellationToken ct) => payload.WriteAsync(new byte[4], ct);
}

/// <summary>Reads records one after another; each one's data is a stream that hashes what passes through.</summary>
internal sealed class RecordReader(Stream payload)
{
    private RecordStream? _current;

    /// <summary>The next record, or null at the end of the payload. Whatever is left of the previous record is skipped.</summary>
    public async Task<(byte Kind, string Name, RecordStream Data)?> NextAsync(CancellationToken ct)
    {
        if (_current is { } prev) await prev.DrainAsync(ct);
        var head = new byte[3];
        var got = await payload.ReadAtLeastAsync(head, 3, throwOnEndOfStream: false, ct);
        if (got == 0) return null;
        if (got < 3) throw new BackupException("backup.truncated");
        var nameLength = BinaryPrimitives.ReadUInt16BigEndian(head.AsSpan(1));
        var nameBytes = new byte[nameLength];
        if (await payload.ReadAtLeastAsync(nameBytes, nameLength, throwOnEndOfStream: false, ct) < nameLength)
            throw new BackupException("backup.truncated");
        string name;
        try { name = new UTF8Encoding(false, throwOnInvalidBytes: true).GetString(nameBytes); }
        catch (DecoderFallbackException) { throw new BackupException("backup.corrupt"); }
        _current = new RecordStream(payload);
        return (head[0], name, _current);
    }
}

/// <summary>One record's data: its segments joined, read-only, ending at the zero length.</summary>
internal sealed class RecordStream(Stream payload) : Stream
{
    private readonly IncrementalHash _sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
    private readonly byte[] _len = new byte[4];
    private long _remaining;
    private long _total;
    private bool _ended;
    private RecordDigest? _digest;

    /// <summary>Size and hash; only once the data has been read to its end.</summary>
    public RecordDigest Digest => _digest ?? throw new InvalidOperationException("Not read to the end.");

    public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
    {
        if (_ended || buffer.Length == 0) return 0;
        if (_remaining == 0)
        {
            if (await payload.ReadAtLeastAsync(_len, 4, throwOnEndOfStream: false, ct) < 4) throw new BackupException("backup.truncated");
            _remaining = BinaryPrimitives.ReadUInt32BigEndian(_len);
            if (_remaining == 0)
            {
                _ended = true;
                _digest = new RecordDigest(_total, Convert.ToHexStringLower(_sha.GetHashAndReset()));
                return 0;
            }
        }
        var n = await payload.ReadAsync(buffer[..(int)Math.Min(buffer.Length, _remaining)], ct);
        if (n == 0) throw new BackupException("backup.truncated");
        _sha.AppendData(buffer.Span[..n]);
        _remaining -= n;
        _total += n;
        return n;
    }

    public async Task DrainAsync(CancellationToken ct)
    {
        var sink = new byte[81920];
        while (await ReadAsync(sink, ct) > 0) { }
    }

    /// <summary>All of a small record (preamble, manifest, key), refused past <paramref name="max"/> bytes.</summary>
    public async Task<byte[]> ReadAllAsync(int max, CancellationToken ct)
    {
        using var ms = new MemoryStream();
        var buf = new byte[8192];
        int n;
        while ((n = await ReadAsync(buf, ct)) > 0)
        {
            if (ms.Length + n > max) throw new BackupException("backup.corrupt");
            ms.Write(buf, 0, n);
        }
        return ms.ToArray();
    }

    public override int Read(byte[] buffer, int offset, int count) => ReadAsync(buffer.AsMemory(offset, count)).AsTask().GetAwaiter().GetResult();
    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken ct) => ReadAsync(buffer.AsMemory(offset, count), ct).AsTask();

    protected override void Dispose(bool disposing)
    {
        if (disposing) _sha.Dispose();
        base.Dispose(disposing);
    }

    public override bool CanRead => true;
    public override bool CanSeek => false;
    public override bool CanWrite => false;
    public override long Length => throw new NotSupportedException();
    public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
    public override void Flush() { }
    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
}
