using System.Globalization;
using ImageMagick;

namespace Bytelog.Api.Files;

/// <summary>
/// Limits for decoding uploaded pictures the browser can't show as they are (HEIC/HEIF, JPEG XL)
/// or that may carry a location (AVIF). Section "Images".
/// </summary>
public sealed class ImageOptions
{
    public const string Section = "Images";
    /// <summary>Largest picture decoded, in pixels (width × height).</summary>
    public long MaxPixels { get; set; } = 100_000_000;
    /// <summary>Seconds one decode may take.</summary>
    public int TimeoutSeconds { get; set; } = 30;
    /// <summary>Memory the decoder may use before it goes to disk and then gives up, in MiB.</summary>
    public int MaxMemoryMiB { get; set; } = 768;
    /// <summary>Temporary disk space the decoder may use once it is out of memory, in MiB; past it the picture is refused.</summary>
    public int MaxDiskMiB { get; set; } = 1024;
    /// <summary>JPEG quality of converted pictures.</summary>
    public int JpegQuality { get; set; } = 90;
    /// <summary>AVIF quality when one has to be written again (its location removed).</summary>
    public int AvifQuality { get; set; } = 80;
}

/// <summary>The picture couldn't be read (<see cref="Code"/> is the API error code).</summary>
public sealed class ImageDecodeException(string code, Exception? inner = null) : Exception(code, inner)
{
    public string Code { get; } = code;
}

/// <summary>The few camera facts an image block shows (no location), as the client's ImageExif.</summary>
public sealed record ExifSummary(
    string? Make, string? Model, string? Lens, double? FocalLength, double? FNumber, double? ExposureTime, int? Iso, string? TakenAt);

/// <summary>What is stored instead of the upload.</summary>
public sealed record ConvertedImage(byte[] Bytes, string ContentType, string Extension);

/// <summary>
/// Pictures from phones and new formats, made safe to serve and show: HEIC/HEIF and JPEG XL become
/// JPEG (orientation applied, colour profile kept, EXIF kept without any location); AVIF stays AVIF
/// unless it carries a location, then it is written again without it. The original is never kept.
/// Decoding goes through ImageMagick (libheif + libde265, libjxl, libavif) with resource limits.
/// </summary>
public static class ImageConversion
{
    private static readonly Lock Gate = new();
    private static ImageOptions? _applied;

    /// <summary>Sniffed types handled here.</summary>
    public static bool Handles(string contentType) => contentType is "image/heic" or "image/jxl" or "image/avif";

    /// <summary>Process-wide decoder limits (ImageMagick's are global), set once from the options.</summary>
    public static void ApplyLimits(ImageOptions options)
    {
        lock (Gate)
        {
            if (_applied == options) return;
            var side = (ulong)Math.Min(int.MaxValue, Math.Max(1, (long)Math.Sqrt(options.MaxPixels) * 8));
            ResourceLimits.Width = side;
            ResourceLimits.Height = side;
            ResourceLimits.Area = (ulong)options.MaxPixels * 4;
            ResourceLimits.Memory = (ulong)options.MaxMemoryMiB * 1024 * 1024;
            ResourceLimits.Disk = (ulong)Math.Max(0, options.MaxDiskMiB) * 1024 * 1024;
            ResourceLimits.Time = (ulong)Math.Max(1, options.TimeoutSeconds);
            _applied = options;
        }
    }

    /// <summary>The stored form of an upload of <paramref name="contentType"/>; null when it can stay as it is.</summary>
    public static ConvertedImage? Convert(byte[] input, string contentType, ImageOptions options)
    {
        if (!Handles(contentType)) return null;
        ApplyLimits(options);
        var format = contentType switch { "image/heic" => MagickFormat.Heic, "image/jxl" => MagickFormat.Jxl, _ => MagickFormat.Avif };

        // Its size first, from the header: a picture over the limit is refused before any pixel is decoded.
        uint width, height;
        try
        {
            var info = new MagickImageInfo(input, new MagickReadSettings { Format = format });
            (width, height) = (info.Width, info.Height);
        }
        catch (MagickException e) { throw new ImageDecodeException(IsLimit(e) ? TooLarge(options) : "file.image_decode", e); }
        if (width == 0 || height == 0) throw new ImageDecodeException("file.image_decode");
        if ((long)width * height > options.MaxPixels) throw new ImageDecodeException(TooLarge(options));

        try
        {
            if (format == MagickFormat.Avif)
            {
                // AVIF shows in every browser: keep the file unless it carries a location.
                using var probe = new MagickImage();
                probe.Ping(input, new MagickReadSettings { Format = format });
                if (!HasLocation(probe)) return null;
            }

            // A HEIC collection (burst, Live Photo): only its primary picture.
            using var image = new MagickImage(input, new MagickReadSettings { Format = format, FrameIndex = 0, FrameCount = 1 });
            // HEIF rotation (irot/imir) is applied by libheif while decoding; EXIF orientation (JPEG XL) here.
            image.AutoOrient();
            image.Orientation = Orientation.TopLeft;
            Clean(image);

            if (format == MagickFormat.Avif)
            {
                image.Format = MagickFormat.Avif;
                image.Quality = (uint)Math.Clamp(options.AvifQuality, 1, 100);
                return new ConvertedImage(image.ToByteArray(), "image/avif", ".avif");
            }
            image.Format = MagickFormat.Jpeg;
            image.Quality = (uint)Math.Clamp(options.JpegQuality, 1, 100);
            image.Settings.SetDefine(MagickFormat.Jpeg, "sampling-factor", "4:2:0");
            return new ConvertedImage(image.ToByteArray(), "image/jpeg", ".jpg");
        }
        catch (MagickException e) { throw new ImageDecodeException(IsLimit(e) ? TooLarge(options) : "file.image_decode", e); }
    }

    private static string TooLarge(ImageOptions o) => $"file.image_too_large|{o.MaxPixels / 1_000_000}";

    private static bool IsLimit(MagickException e) => e is MagickResourceLimitErrorException
        || e.Message.Contains("limit", StringComparison.OrdinalIgnoreCase) || e.Message.Contains("TimeLimitExceeded", StringComparison.Ordinal);

    /// <summary>
    /// Keeps the colour profile and the camera's EXIF; removes every GPS tag, the maker note (vendors
    /// keep places there too), the EXIF thumbnail, and XMP/IPTC (which can name places).
    /// </summary>
    internal static void Clean(IMagickImage<byte> image)
    {
        var exif = image.GetExifProfile();
        if (exif is not null)
        {
            foreach (var value in exif.Values.ToList())
                if (IsLocationTag(value.Tag)) exif.RemoveValue(value.Tag);
            exif.RemoveValue(ExifTag.MakerNote);
            exif.RemoveValue(ExifTag.GPSIFDOffset);
            exif.SetValue(ExifTag.Orientation, (ushort)1);
            exif.RemoveThumbnail();
            image.SetProfile(exif);
        }
        image.RemoveProfile("xmp");
        image.RemoveProfile("iptc");
        image.RemoveProfile("8bim");
    }

    private static bool IsLocationTag(ExifTag tag) => tag.ToString().StartsWith("GPS", StringComparison.Ordinal);

    private static bool HasLocation(IMagickImage<byte> image) =>
        image.GetExifProfile()?.Values.Any(v => IsLocationTag(v.Tag) || v.Tag == ExifTag.MakerNote) == true
        || image.HasProfile("xmp") || image.HasProfile("iptc") || image.HasProfile("8bim");

    /// <summary>Camera facts of a picture (read from its header only), or null when there are none.</summary>
    public static ExifSummary? ReadExif(byte[] bytes, ImageOptions options)
    {
        ApplyLimits(options);
        try
        {
            using var image = new MagickImage();
            image.Ping(bytes);
            var exif = image.GetExifProfile();
            if (exif is null) return null;
            string? Text(ExifTag<string> tag) => exif.GetValue(tag)?.Value is { } s && s.Trim('\0', ' ') is { Length: > 0 } t ? (t.Length > 100 ? t[..100] : t) : null;
            double? Num(ExifTag<Rational> tag) => exif.GetValue(tag)?.Value is { Denominator: > 0 } r ? Math.Round(r.ToDouble(), 6) : null;
            var iso = exif.GetValue(ExifTag.ISOSpeedRatings)?.Value is { Length: > 0 } isos ? isos[0] : (int?)null;
            var taken = Text(ExifTag.DateTimeOriginal) is { } d && DateTime.TryParseExact(d, "yyyy:MM:dd HH:mm:ss", CultureInfo.InvariantCulture, DateTimeStyles.None, out var t2)
                ? t2.ToString("yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture) : null;
            var summary = new ExifSummary(Text(ExifTag.Make), Text(ExifTag.Model), Text(ExifTag.LensModel),
                Num(ExifTag.FocalLength), Num(ExifTag.FNumber), Num(ExifTag.ExposureTime), iso is > 0 ? iso : null, taken);
            return summary is { Make: null, Model: null, Lens: null, FocalLength: null, FNumber: null, ExposureTime: null, Iso: null, TakenAt: null } ? null : summary;
        }
        catch (MagickException) { return null; }
    }
}
