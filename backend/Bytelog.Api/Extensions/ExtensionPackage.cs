using System.IO.Compression;
using System.Security.Cryptography;

namespace Bytelog.Api.Extensions;

/// <summary>One of a package's files, as it will be stored and served.</summary>
/// <param name="Integrity">"sha384-…" for subresource integrity.</param>
public sealed record PackageFile(string Path, byte[] Content, string Sha256, string Integrity, string ContentType);

/// <summary>A package read and checked: its manifest, its listed files, and its signature files when it has them.</summary>
public sealed record ExtensionPackage(ExtensionManifest Manifest, byte[] ManifestBytes, IReadOnlyList<PackageFile> Files,
    byte[]? Signature, byte[]? PublicKey);

/// <summary>
/// Reads an uploaded package (a zip). Sizes are what decompression actually yields, counted as it
/// goes (the sizes a zip declares are not believed); paths are checked before anything is used, and
/// nothing is ever written to disk. Every file but the manifest and its signature must be listed in
/// the manifest with its SHA-256.
/// </summary>
public static class ExtensionPackageReader
{
    public const long MaxPackageBytes = 2 * 1024 * 1024;
    public const int MaxEntries = 32;
    /// <summary>Directory entries are skipped, but not without end.</summary>
    public const int MaxDirectoryEntries = 64;
    public const long MaxFileBytes = 1024 * 1024;
    public const long MaxTotalBytes = 4 * 1024 * 1024;
    public const int MaxManifestBytes = 64 * 1024;
    /// <summary>A theme template (.liquid).</summary>
    public const int MaxTemplateBytes = 64 * 1024;

    public static string ContentTypeOf(string path) => ExtensionManifestReader.ExtensionOf(path) switch
    {
        ".js" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".json" => "application/json; charset=utf-8",
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".webp" => "image/webp",
        ".gif" => "image/gif",
        ".svg" => "image/svg+xml",
        ".woff2" => "font/woff2",
        ".txt" => "text/plain; charset=utf-8",
        ".md" => "text/markdown; charset=utf-8",
        ".liquid" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    };

    public static string Integrity(byte[] content) => "sha384-" + Convert.ToBase64String(SHA384.HashData(content));

    public static bool TryRead(byte[] zip, out ExtensionPackage package, out string error)
    {
        package = null!;
        if (zip.Length > MaxPackageBytes) { error = "extension.too_large"; return false; }
        Dictionary<string, byte[]> entries;
        try
        {
            if (!TryUnzip(zip, out entries, out error)) return false;
        }
        catch (Exception e) when (e is InvalidDataException or NotSupportedException or IOException or ArgumentException)
        {
            error = "extension.not_zip";
            return false;
        }

        if (!entries.TryGetValue(ExtensionManifestReader.ManifestPath, out var manifestBytes)) { error = "extension.manifest_missing"; return false; }
        if (!ExtensionManifestReader.TryRead(manifestBytes, out var manifest, out error)) return false;

        // Every other file is listed, and every listed file is there with the bytes it names.
        foreach (var path in entries.Keys.Order(StringComparer.Ordinal))
        {
            if (ExtensionManifestReader.IsReserved(path)) continue;
            if (!manifest.Files.ContainsKey(path)) { error = $"extension.unlisted_file|{path}"; return false; }
        }
        var files = new List<PackageFile>();
        foreach (var (path, sha) in manifest.Files)
        {
            if (!entries.TryGetValue(path, out var content)) { error = $"extension.missing_file|{path}"; return false; }
            var actual = Convert.ToHexStringLower(SHA256.HashData(content));
            if (actual != sha) { error = $"extension.hash_mismatch|{path}"; return false; }
            files.Add(new PackageFile(path, content, actual, Integrity(content), ContentTypeOf(path)));
        }

        // Templates are text: UTF-8 (what is in them is the frontend's to check as it renders them).
        foreach (var path in manifest.Templates.Values)
        {
            if (!IsUtf8(entries[path])) { error = $"extension.manifest_invalid|files.{path}"; return false; }
        }

        foreach (var block in manifest.Blocks)
        {
            if (block.Schema is not { } schemaPath) continue;
            if (ExtensionSchema.TryCompile(entries[schemaPath]) is null) { error = $"extension.schema_invalid|{schemaPath}"; return false; }
        }

        package = new ExtensionPackage(manifest, manifestBytes, files,
            entries.GetValueOrDefault(ExtensionManifestReader.SignaturePath), entries.GetValueOrDefault(ExtensionManifestReader.PublicKeyPath));
        error = "";
        return true;
    }

    private static bool TryUnzip(byte[] zip, out Dictionary<string, byte[]> entries, out string error)
    {
        entries = new Dictionary<string, byte[]>(StringComparer.Ordinal);
        error = "";
        using var archive = new ZipArchive(new MemoryStream(zip, writable: false), ZipArchiveMode.Read);
        var all = archive.Entries;
        var files = all.Where(e => !IsDirectory(e)).ToList();
        if (files.Count > MaxEntries || all.Count - files.Count > MaxDirectoryEntries) { error = "extension.too_many_files"; return false; }

        // Names first: nothing is read from a package that has a path it may not have.
        foreach (var entry in files)
        {
            var path = entry.FullName;
            var ok = ExtensionManifestReader.IsReserved(path) || ExtensionManifestReader.IsValidFilePath(path);
            if (!ok || entries.ContainsKey(path)) { error = $"extension.bad_path|{Shown(path)}"; return false; }
            entries[path] = [];
        }

        long total = 0;
        var buffer = new byte[81920];
        foreach (var entry in files)
        {
            var path = entry.FullName;
            var limit = path == ExtensionManifestReader.ManifestPath ? MaxManifestBytes
                : ExtensionManifestReader.ExtensionOf(path) == ExtensionManifestReader.TemplateExtension ? MaxTemplateBytes
                : MaxFileBytes;
            using var input = entry.Open();
            using var output = new MemoryStream();
            int n;
            while ((n = input.Read(buffer, 0, buffer.Length)) > 0)
            {
                if (output.Length + n > limit) { error = $"extension.file_too_large|{path}"; return false; }
                total += n;
                if (total > MaxTotalBytes) { error = "extension.too_large"; return false; }
                output.Write(buffer, 0, n);
            }
            entries[path] = output.ToArray();
        }
        return true;
    }

    private static bool IsUtf8(byte[] bytes)
    {
        try
        {
            _ = new System.Text.UTF8Encoding(false, throwOnInvalidBytes: true).GetCharCount(bytes);
            return true;
        }
        catch (System.Text.DecoderFallbackException)
        {
            return false;
        }
    }

    private static bool IsDirectory(ZipArchiveEntry e) => e.FullName.EndsWith('/') && e.Length == 0;

    /// <summary>A path as an error shows it: printable and not too long.</summary>
    private static string Shown(string path)
    {
        var clean = new string(path.Where(c => !char.IsControl(c) && c != '|').Take(120).ToArray());
        return clean.Length == 0 ? "?" : clean;
    }
}
