using System.Security.Cryptography;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.Files;

public sealed class FileStorageOptions
{
    public const string Section = "Files";
    /// <summary>Directory for file bytes; relative paths are under the content root.</summary>
    public string Path { get; set; } = "storage/files";
    public long MaxBytes { get; set; } = 20 * 1024 * 1024;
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
        _root = System.IO.Path.GetFullPath(System.IO.Path.Combine(env.ContentRootPath, options.Value.Path));
        _maxBytes = options.Value.MaxBytes;
        Directory.CreateDirectory(_root);
    }

    public long MaxBytes => _maxBytes;

    /// <summary>Streams to a temp file while hashing and enforcing the size limit, then moves it into place.</summary>
    public async Task<StoredFile> SaveAsync(Guid id, Stream source, CancellationToken ct)
    {
        var final = PathFor(id);
        Directory.CreateDirectory(System.IO.Path.GetDirectoryName(final)!);
        var temp = final + ".tmp-" + Guid.NewGuid().ToString("N");

        var head = new byte[16];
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

    public Stream? OpenRead(Guid id)
    {
        var path = PathFor(id);
        return File.Exists(path)
            ? new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, useAsync: true)
            : null;
    }

    private string PathFor(Guid id)
    {
        var n = id.ToString("N");
        return System.IO.Path.Combine(_root, n[..2], n[2..4], n);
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
        return "application/octet-stream";
    }

    /// <summary>Only raster images are shown inline; everything else is a download.</summary>
    public static bool IsInlineSafe(string contentType) =>
        contentType is "image/png" or "image/jpeg" or "image/gif" or "image/webp";
}
