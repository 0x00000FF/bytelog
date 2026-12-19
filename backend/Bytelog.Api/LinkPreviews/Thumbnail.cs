using SkiaSharp;

namespace Bytelog.Api.LinkPreviews;

public sealed record ThumbnailImage(byte[] Data, string ContentType, int Width, int Height);

/// <summary>
/// Turns a page's og:image into the thumbnail readers see: decoded here, turned upright (EXIF
/// orientation), shrunk to at most <see cref="MaxWidth"/> pixels wide and encoded afresh as WebP,
/// so nothing of the original file (metadata, trailing data, extra frames) reaches readers.
/// </summary>
public static class Thumbnail
{
    public const int MaxWidth = 1200;
    public const int MaxSide = 16384;
    public const long MaxPixels = 40_000_000;
    private const int Quality = 82;

    /// <summary>Null when the bytes are no image Skia can decode, or are too large to decode safely.</summary>
    public static ThumbnailImage? Make(byte[] bytes) => Make(bytes, MaxWidth);

    /// <summary>As <see cref="Make(byte[])"/>, at most <paramref name="maxWidth"/> wide and <paramref name="maxHeight"/> high.</summary>
    public static ThumbnailImage? Make(byte[] bytes, int maxWidth, int maxHeight = int.MaxValue)
    {
        using var data = SKData.CreateCopy(bytes);
        using var codec = SKCodec.Create(data);
        if (codec is null) return null;

        // Header dimensions only: a decompression bomb is refused before any pixel is decoded.
        var (w, h) = (codec.Info.Width, codec.Info.Height);
        if (w <= 0 || h <= 0 || w > MaxSide || h > MaxSide || (long)w * h > MaxPixels) return null;

        var origin = codec.EncodedOrigin;
        var swap = origin is SKEncodedOrigin.LeftTop or SKEncodedOrigin.RightTop or SKEncodedOrigin.RightBottom or SKEncodedOrigin.LeftBottom;
        var (shownW, shownH) = swap ? (h, w) : (w, h);
        var k = Math.Min(1.0, Math.Min((double)maxWidth / shownW, (double)maxHeight / shownH));
        var outW = Math.Max(1, (int)Math.Round(shownW * k));
        var outH = Math.Max(1, (int)Math.Round(shownH * k));
        // Size before turning upright.
        var (rawW, rawH) = swap ? (outH, outW) : (outW, outH);

        // JPEG and WebP can decode at a smaller scale directly; then resample to the exact size.
        var scaled = codec.GetScaledDimensions((float)rawW / w);
        if (scaled.Width < rawW || scaled.Height < rawH) scaled = new SKSizeI(w, h);
        var decodeInfo = new SKImageInfo(scaled.Width, scaled.Height, SKColorType.Rgba8888, SKAlphaType.Premul);
        using var decoded = new SKBitmap(decodeInfo);
        var result = codec.GetPixels(decodeInfo, decoded.GetPixels());
        if (result is not (SKCodecResult.Success or SKCodecResult.IncompleteInput)) return null;

        using var resized = scaled.Width == rawW && scaled.Height == rawH
            ? decoded.Copy()
            : decoded.Resize(new SKImageInfo(rawW, rawH, SKColorType.Rgba8888, SKAlphaType.Premul),
                new SKSamplingOptions(SKCubicResampler.Mitchell));
        if (resized is null) return null;

        using var surface = SKSurface.Create(new SKImageInfo(outW, outH, SKColorType.Rgba8888, SKAlphaType.Premul));
        if (surface is null) return null;
        var canvas = surface.Canvas;
        canvas.Clear(SKColors.Transparent);
        canvas.SetMatrix(Upright(origin, outW, outH));
        using (var upright = SKImage.FromBitmap(resized))
            canvas.DrawImage(upright, 0, 0, new SKSamplingOptions(SKFilterMode.Nearest)); // whole-pixel moves only
        canvas.Flush();

        using var image = surface.Snapshot();
        using var encoded = image.Encode(SKEncodedImageFormat.Webp, Quality);
        if (encoded is null) return null;
        return new ThumbnailImage(encoded.ToArray(), "image/webp", outW, outH);
    }

    /// <summary>Maps the stored (raw) pixel grid onto the upright output of size w × h.</summary>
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
