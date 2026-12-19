using System.Security.Cryptography;
using SkiaSharp;

namespace Bytelog.Api.Settings;

/// <summary>The files of one site icon, by public name (see <see cref="SiteIconImages.Names"/>).</summary>
public sealed record SiteIconSet(string Version, IReadOnlyDictionary<string, byte[]> Files);

/// <summary>
/// Turns an uploaded picture into the site's icon files. The picture is decoded here (only its first
/// frame), refused when its header says it is too small or too large to decode safely, turned upright
/// (EXIF orientation), cropped to the centred square and encoded afresh, so nothing of the original
/// file (metadata, trailing data, other frames) is served.
/// </summary>
public static class SiteIconImages
{
    public const int MinSide = 48;
    public const int MaxSide = 8192;
    public const long MaxPixels = 40_000_000;
    public const long MaxBytes = 5 * 1024 * 1024;

    public const string Favicon = "favicon.ico";
    public const string AppleTouch = "apple-touch-icon.png";
    public static readonly string[] Names = ["icon-32.png", "icon-192.png", "icon-512.png", AppleTouch, Favicon];

    /// <summary>Pixel size of each PNG; the ICO holds <see cref="IcoSizes"/>.</summary>
    public static readonly IReadOnlyDictionary<string, int> PngSizes = new Dictionary<string, int>
    {
        ["icon-32.png"] = 32, ["icon-192.png"] = 192, ["icon-512.png"] = 512, [AppleTouch] = 180,
    };
    public static readonly int[] IcoSizes = [16, 32, 48];

    public const string InvalidCode = "icon.invalid";
    public static string TooSmallCode => $"icon.too_small|{MinSide}";
    public static string TooLargeCode => $"icon.too_large|{MaxSide}|{MaxPixels / 1_000_000}";
    public static string FileTooLargeCode => $"icon.file_too_large|{MaxBytes / (1024 * 1024)}";

    public static string ContentType(string name) => name.EndsWith(".ico", StringComparison.Ordinal) ? "image/x-icon" : "image/png";

    /// <summary>The icon files, or an error code (<c>icon.*</c>) when the bytes are refused.</summary>
    public static (SiteIconSet? Set, string? Error) Make(byte[] bytes)
    {
        if (bytes.LongLength > MaxBytes) return (null, FileTooLargeCode);
        using var data = SKData.CreateCopy(bytes);
        using var codec = SKCodec.Create(data);
        if (codec is null) return (null, InvalidCode);
        var format = codec.EncodedFormat;
        if (format is not (SKEncodedImageFormat.Png or SKEncodedImageFormat.Jpeg or SKEncodedImageFormat.Webp or SKEncodedImageFormat.Gif))
            return (null, InvalidCode);

        // Header dimensions only: a decompression bomb is refused before any pixel is decoded.
        var (w, h) = (codec.Info.Width, codec.Info.Height);
        if (w <= 0 || h <= 0) return (null, InvalidCode);
        if (w > MaxSide || h > MaxSide || (long)w * h > MaxPixels) return (null, TooLargeCode);
        if (Math.Min(w, h) < MinSide) return (null, TooSmallCode);

        using var square = DecodeSquare(codec);
        if (square is null) return (null, InvalidCode);

        // Everything smaller comes from one 512 (or the square itself, when it is smaller than that).
        using var basis = square.Width >= 512 ? Resize(square, 512) : null;
        var from = basis ?? square;
        var files = new Dictionary<string, byte[]>();
        foreach (var (name, size) in PngSizes)
        {
            using var img = size == from.Width ? null : Resize(from, size);
            files[name] = name == AppleTouch ? EncodeOpaque(img ?? from) : EncodePng(img ?? from);
        }
        var icoImages = new List<(int, byte[])>();
        foreach (var size in IcoSizes)
        {
            using var img = Resize(from, size);
            icoImages.Add((size, EncodePng(img)));
        }
        files[Favicon] = WriteIco(icoImages);
        return (new SiteIconSet(VersionOf(files), files), null);
    }

    /// <summary>A stamp of the files' contents: the same picture gives the same version.</summary>
    internal static string VersionOf(IReadOnlyDictionary<string, byte[]> files)
    {
        using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        foreach (var name in Names) sha.AppendData(files[name]);
        return Convert.ToHexStringLower(sha.GetHashAndReset())[..16];
    }

    /// <summary>The first frame, upright, cropped to its centred square (smaller first if it is large).</summary>
    private static SKImage? DecodeSquare(SKCodec codec)
    {
        var (w, h) = (codec.Info.Width, codec.Info.Height);
        // JPEG and WebP can decode at a smaller scale directly, as long as the square stays 512 or more.
        var info = new SKImageInfo(w, h, SKColorType.Rgba8888, SKAlphaType.Premul);
        var want = 1024f / Math.Min(w, h);
        if (want < 1)
        {
            var scaled = codec.GetScaledDimensions(want);
            if (Math.Min(scaled.Width, scaled.Height) >= 512 && scaled.Width <= w && scaled.Height <= h)
                info = new SKImageInfo(scaled.Width, scaled.Height, SKColorType.Rgba8888, SKAlphaType.Premul);
        }
        using var bitmap = new SKBitmap(info);
        if (codec.GetPixels(info, bitmap.GetPixels()) != SKCodecResult.Success) return null;
        bitmap.SetImmutable();
        SKImage raw = SKImage.FromBitmap(bitmap);
        try
        {
            // Halve the whole picture while the square would stay 1024 or more: each halving is a 2×2 average.
            while (Math.Min(raw.Width, raw.Height) >= 2048)
            {
                var half = Draw(raw, raw.Width / 2, raw.Height / 2, new SKSamplingOptions(SKFilterMode.Linear));
                raw.Dispose();
                raw = half;
            }

            var origin = codec.EncodedOrigin;
            var swap = origin is SKEncodedOrigin.LeftTop or SKEncodedOrigin.RightTop or SKEncodedOrigin.RightBottom or SKEncodedOrigin.LeftBottom;
            var (shownW, shownH) = swap ? (raw.Height, raw.Width) : (raw.Width, raw.Height);
            var side = Math.Min(shownW, shownH);
            var (ox, oy) = ((shownW - side) / 2, (shownH - side) / 2);

            using var surface = SKSurface.Create(new SKImageInfo(side, side, SKColorType.Rgba8888, SKAlphaType.Premul));
            if (surface is null) return null;
            var canvas = surface.Canvas;
            canvas.Clear(SKColors.Transparent);
            canvas.SetMatrix(SKMatrix.CreateTranslation(-ox, -oy).PreConcat(Upright(origin, shownW, shownH)));
            canvas.DrawImage(raw, 0, 0, new SKSamplingOptions(SKFilterMode.Nearest)); // whole-pixel moves only
            canvas.Flush();
            return surface.Snapshot();
        }
        finally
        {
            raw.Dispose();
        }
    }

    /// <summary>
    /// A square image at <paramref name="size"/>: halved (2×2 averages) while it is at least twice
    /// as large, then resampled once with a Mitchell filter; enlarged the same way.
    /// </summary>
    internal static SKImage Resize(SKImage source, int size)
    {
        SKImage? owned = null;
        var current = source;
        while (current.Width / 2 >= size)
        {
            var half = Draw(current, current.Width / 2, current.Height / 2, new SKSamplingOptions(SKFilterMode.Linear));
            owned?.Dispose();
            owned = current = half;
        }
        if (current.Width == size && current.Height == size)
            return owned ?? Draw(source, size, size, new SKSamplingOptions(SKFilterMode.Nearest));
        var result = Draw(current, size, size, new SKSamplingOptions(SKCubicResampler.Mitchell));
        owned?.Dispose();
        return result;
    }

    private static SKImage Draw(SKImage source, int w, int h, SKSamplingOptions sampling)
    {
        using var surface = SKSurface.Create(new SKImageInfo(w, h, SKColorType.Rgba8888, SKAlphaType.Premul))
            ?? throw new InvalidOperationException("No surface.");
        var canvas = surface.Canvas;
        canvas.Clear(SKColors.Transparent);
        canvas.DrawImage(source, new SKRect(0, 0, source.Width, source.Height), new SKRect(0, 0, w, h), sampling);
        canvas.Flush();
        return surface.Snapshot();
    }

    private static byte[] EncodePng(SKImage image)
    {
        using var data = image.Encode(SKEncodedImageFormat.Png, 100) ?? throw new InvalidOperationException("PNG encoding failed.");
        return data.ToArray();
    }

    /// <summary>A PNG with no alpha channel: white behind whatever was transparent (iOS draws black there otherwise).</summary>
    private static byte[] EncodeOpaque(SKImage image)
    {
        using var surface = SKSurface.Create(new SKImageInfo(image.Width, image.Height, SKColorType.Rgb888x, SKAlphaType.Opaque))
            ?? throw new InvalidOperationException("No surface.");
        surface.Canvas.Clear(SKColors.White);
        surface.Canvas.DrawImage(image, 0, 0, new SKSamplingOptions(SKFilterMode.Nearest));
        surface.Canvas.Flush();
        using var snapshot = surface.Snapshot();
        return EncodePng(snapshot);
    }

    /// <summary>
    /// An ICO container of PNG images: ICONDIR (reserved 0, type 1, count), one 16-byte
    /// ICONDIRENTRY per image (width, height — 0 meaning 256 —, colour count 0, reserved 0,
    /// planes 1, 32 bits per pixel, byte length, offset), then the PNGs in order. Little-endian.
    /// </summary>
    public static byte[] WriteIco(IReadOnlyList<(int Size, byte[] Png)> images)
    {
        if (images.Count is 0 or > ushort.MaxValue) throw new ArgumentException("An ICO holds 1 to 65535 images.", nameof(images));
        using var ms = new MemoryStream();
        using (var w = new BinaryWriter(ms, System.Text.Encoding.ASCII, leaveOpen: true))
        {
            w.Write((ushort)0);
            w.Write((ushort)1);
            w.Write((ushort)images.Count);
            var offset = 6 + 16 * images.Count;
            foreach (var (size, png) in images)
            {
                if (size is < 1 or > 256) throw new ArgumentOutOfRangeException(nameof(images), "ICO images are 1 to 256 pixels.");
                var b = (byte)(size == 256 ? 0 : size);
                w.Write(b);
                w.Write(b);
                w.Write((byte)0);
                w.Write((byte)0);
                w.Write((ushort)1);
                w.Write((ushort)32);
                w.Write((uint)png.Length);
                w.Write((uint)offset);
                offset += png.Length;
            }
            foreach (var (_, png) in images) w.Write(png);
        }
        return ms.ToArray();
    }

    /// <summary>Maps the stored (raw) pixel grid onto the upright picture of size w × h.</summary>
    private static SKMatrix Upright(SKEncodedOrigin origin, int w, int h) => origin switch
    {
        SKEncodedOrigin.TopRight => new SKMatrix(-1, 0, w, 0, 1, 0, 0, 0, 1),     // mirrored
        SKEncodedOrigin.BottomRight => new SKMatrix(-1, 0, w, 0, -1, h, 0, 0, 1), // 180°
        SKEncodedOrigin.BottomLeft => new SKMatrix(1, 0, 0, 0, -1, h, 0, 0, 1),   // flipped
        SKEncodedOrigin.LeftTop => new SKMatrix(0, 1, 0, 1, 0, 0, 0, 0, 1),       // transposed
        SKEncodedOrigin.RightTop => new SKMatrix(0, -1, w, 1, 0, 0, 0, 0, 1),     // 90° clockwise
        SKEncodedOrigin.RightBottom => new SKMatrix(0, -1, w, -1, 0, h, 0, 0, 1), // transversed
        SKEncodedOrigin.LeftBottom => new SKMatrix(0, 1, 0, -1, 0, h, 0, 0, 1),   // 90° counter-clockwise
        _ => SKMatrix.Identity,
    };
}
