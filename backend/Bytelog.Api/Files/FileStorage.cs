using System.Security.Cryptography;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.Files;

public sealed class FileStorageOptions
{
    public const string Section = "Files";
    /// <summary>Directory for file bytes; relative paths are under the content root.</summary>
    public string Path { get; set; } = "storage/files";
    public long MaxBytes { get; set; } = 20 * 1024 * 1024;
    /// <summary>
    /// How much a member may have uploaded that no post or comment shows (and that is not a profile
    /// picture) before further uploads are refused. Admins have no limit.
    /// </summary>
    public long MaxPendingBytes { get; set; } = 1024L * 1024 * 1024;
}

public sealed record StoredFile(long Size, byte[] Sha256, byte[] Head);

public sealed class FileTooLargeException() : Exception("File is too large.");

/// <summary>Local-disk storage keyed by file id. Swap for object storage behind the same shape later.</summary>
public sealed class FileStorage
{
    private readonly string _root;
    private readonly long _maxBytes;

    public FileStorage(IOptions<FileStorageOptions> options, IWebHostEnvironment env)
    {
        _root = RootOf(options.Value, env);
        _maxBytes = options.Value.MaxBytes;
        MaxPendingBytes = options.Value.MaxPendingBytes;
        Directory.CreateDirectory(_root);
    }

    public long MaxBytes => _maxBytes;

    public long MaxPendingBytes { get; }

    /// <summary>The folder uploads live in (Files:Path, under the content root when relative).</summary>
    internal static string RootOf(FileStorageOptions options, IHostEnvironment env) =>
        System.IO.Path.GetFullPath(System.IO.Path.Combine(env.ContentRootPath, options.Path));

    internal string Root => _root;

    /// <summary>Streams to a temp file while hashing and enforcing the size limit, then moves it into place.</summary>
    public async Task<StoredFile> SaveAsync(Guid id, Stream source, CancellationToken ct)
    {
        var final = PathFor(id);
        Directory.CreateDirectory(System.IO.Path.GetDirectoryName(final)!);
        var temp = final + ".tmp-" + Guid.NewGuid().ToString("N");

        var head = new byte[64];
        var headLen = 0;
        long total = 0;
        using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        try
        {
            await using (var dest = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, useAsync: true))
            {
                var buf = new byte[81920];
                int n;
                while ((n = await source.ReadAsync(buf, ct)) > 0)
                {
                    total += n;
                    if (total > _maxBytes) throw new FileTooLargeException();
                    if (headLen < head.Length)
                    {
                        var take = Math.Min(head.Length - headLen, n);
                        Buffer.BlockCopy(buf, 0, head, headLen, take);
                        headLen += take;
                    }
                    sha.AppendData(buf, 0, n);
                    await dest.WriteAsync(buf.AsMemory(0, n), ct);
                }
            }
            File.Move(temp, final);
            return new StoredFile(total, sha.GetHashAndReset(), head[..headLen]);
        }
        catch
        {
            File.Delete(temp);
            throw;
        }
    }

    /// <summary>Puts other bytes in place of a stored file (a converted picture); the original is gone.</summary>
    public async Task<StoredFile> ReplaceAsync(Guid id, byte[] bytes, CancellationToken ct)
    {
        var final = PathFor(id);
        var temp = final + ".tmp-" + Guid.NewGuid().ToString("N");
        try
        {
            await File.WriteAllBytesAsync(temp, bytes, ct);
            File.Move(temp, final, overwrite: true);
        }
        catch
        {
            File.Delete(temp);
            throw;
        }
        return new StoredFile(bytes.Length, SHA256.HashData(bytes), bytes[..Math.Min(64, bytes.Length)]);
    }

    /// <summary>A stored file's bytes (uploads are at most <see cref="MaxBytes"/>).</summary>
    public Task<byte[]> ReadAllAsync(Guid id, CancellationToken ct) => File.ReadAllBytesAsync(PathFor(id), ct);

    public void Delete(Guid id) => File.Delete(PathFor(id));

    public Stream? OpenRead(Guid id)
    {
        var path = PathFor(id);
        return File.Exists(path)
            ? new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, useAsync: true)
            : null;
    }

    internal string PathFor(Guid id) => System.IO.Path.Combine(_root, RelativePathFor(id));

    /// <summary>Where a file goes under the root: two levels of fan-out by id.</summary>
    internal static string RelativePathFor(Guid id)
    {
        var n = id.ToString("N");
        return System.IO.Path.Combine(n[..2], n[2..4], n);
    }
}

public static class ContentSniffer
{
    /// <summary>Content types the server is willing to name. Anything else is application/octet-stream.</summary>
    public static string Sniff(ReadOnlySpan<byte> head)
    {
        if (head.StartsWith((ReadOnlySpan<byte>)[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) return "image/png";
        if (head.StartsWith((ReadOnlySpan<byte>)[0xFF, 0xD8, 0xFF])) return "image/jpeg";
        if (head.StartsWith("GIF87a"u8) || head.StartsWith("GIF89a"u8)) return "image/gif";
        if (head.Length >= 12 && head.StartsWith("RIFF"u8) && head[8..12].SequenceEqual("WEBP"u8)) return "image/webp";
        if (head.StartsWith("%PDF-"u8)) return "application/pdf";
        if (head.Length >= 12 && head[4..8].SequenceEqual("ftyp"u8))
        {
            var brand = head[8..12];
            if (brand.SequenceEqual("M4A "u8)) return "audio/mp4";
            if (brand.SequenceEqual("avif"u8) || brand.SequenceEqual("avis"u8)) return "image/avif";
            // mif1/msf1 are generic HEIF brands: an AVIF names "avif" among its compatible brands.
            if ((brand.SequenceEqual("mif1"u8) || brand.SequenceEqual("msf1"u8)) && CompatibleBrands(head).Any(b => b is "avif" or "avis")) return "image/avif";
            foreach (var b in HeifBrands) if (brand.SequenceEqual(b)) return "image/heic";
            // QuickTime (an iPhone's .mov): the same boxes as MP4, and browsers play it as MP4.
            if (brand.SequenceEqual("qt  "u8)) return "video/mp4";
            foreach (var b in Mp4Brands) if (brand.SequenceEqual(b)) return "video/mp4";
        }
        // JPEG XL: a bare codestream, or the ISO BMFF container.
        if (head.StartsWith((ReadOnlySpan<byte>)[0xFF, 0x0A])) return "image/jxl";
        if (head.StartsWith((ReadOnlySpan<byte>)[0x00, 0x00, 0x00, 0x0C, 0x4A, 0x58, 0x4C, 0x20, 0x0D, 0x0A, 0x87, 0x0A])) return "image/jxl";
        // EBML: Matroska or WebM; only WebM (its DocType near the start) is named.
        if (head.StartsWith((ReadOnlySpan<byte>)[0x1A, 0x45, 0xDF, 0xA3]) && head.IndexOf("webm"u8) > 0) return "video/webm";
        if (head.StartsWith("OggS"u8)) return "audio/ogg";
        if (head.StartsWith("fLaC"u8)) return "audio/flac";
        if (head.Length >= 12 && head.StartsWith("RIFF"u8) && head[8..12].SequenceEqual("WAVE"u8)) return "audio/wav";
        if (head.StartsWith("ID3"u8) || (head.Length >= 2 && head[0] == 0xFF && (head[1] & 0xE6) is 0xE2 or 0xE4 or 0xE6)) return "audio/mpeg";
        return "application/octet-stream";
    }

    private static readonly byte[][] HeifBrands = [.. new[] { "heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1" }
        .Select(System.Text.Encoding.ASCII.GetBytes)];

    /// <summary>The compatible brands of an ftyp box that fits in <paramref name="head"/>.</summary>
    private static List<string> CompatibleBrands(ReadOnlySpan<byte> head)
    {
        var size = (int)Math.Min(head.Length, System.Buffers.Binary.BinaryPrimitives.ReadUInt32BigEndian(head));
        var list = new List<string>();
        for (var i = 16; i + 4 <= size; i += 4) list.Add(System.Text.Encoding.ASCII.GetString(head[i..(i + 4)]));
        return list;
    }

    private static readonly byte[][] Mp4Brands = [.. new[] { "isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "dash", "M4V " }
        .Select(System.Text.Encoding.ASCII.GetBytes)];

    /// <summary>
    /// Raster images, and audio and video for players, are served inline (media by their sniffed
    /// type, with ranges); everything else is a download.
    /// </summary>
    public static bool IsInlineSafe(string contentType) =>
        contentType is "image/png" or "image/jpeg" or "image/gif" or "image/webp" or "image/avif"
            or "video/mp4" or "video/webm" or "audio/mp4" or "audio/mpeg" or "audio/ogg" or "audio/flac" or "audio/wav";
}
