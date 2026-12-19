using System.Buffers.Binary;
using Bytelog.Api.Settings;
using SkiaSharp;

namespace Bytelog.Api.Tests;

public class SiteIconTests
{
    /// <summary>A w × h picture: left half red, right half blue, a green square in the middle.</summary>
    private static byte[] Picture(int w, int h, SKEncodedImageFormat format = SKEncodedImageFormat.Png, bool transparent = false)
    {
        using var surface = SKSurface.Create(new SKImageInfo(w, h, SKColorType.Rgba8888, SKAlphaType.Premul));
        var c = surface.Canvas;
        c.Clear(transparent ? SKColors.Transparent : SKColors.Red);
        if (!transparent)
        {
            using var blue = new SKPaint { Color = SKColors.Blue };
            c.DrawRect(w / 2f, 0, w / 2f, h, blue);
        }
        using var green = new SKPaint { Color = SKColors.Lime };
        var s = Math.Min(w, h) / 4f;
        c.DrawRect(w / 2f - s / 2, h / 2f - s / 2, s, s, green);
        using var image = surface.Snapshot();
        using var data = image.Encode(format, 90);
        return data.ToArray();
    }

    private static readonly byte[] PngSignature = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

    private static SKBitmap Decode(byte[] png) => SKBitmap.Decode(png) ?? throw new Xunit.Sdk.XunitException("not decodable");

    [Fact]
    public void Ico_writer_header_directory_and_payloads()
    {
        var a = new byte[] { 1, 2, 3 };
        var b = new byte[] { 4, 5, 6, 7, 8 };
        var c = new byte[] { 9 };
        var ico = SiteIconImages.WriteIco([(16, a), (32, b), (256, c)]);

        Assert.Equal(6 + 3 * 16 + a.Length + b.Length + c.Length, ico.Length);
        Assert.Equal(0, BinaryPrimitives.ReadUInt16LittleEndian(ico.AsSpan(0)));
        Assert.Equal(1, BinaryPrimitives.ReadUInt16LittleEndian(ico.AsSpan(2)));
        Assert.Equal(3, BinaryPrimitives.ReadUInt16LittleEndian(ico.AsSpan(4)));

        var expected = new[] { (16, a, 54), (32, b, 57), (0, c, 62) };
        for (var i = 0; i < 3; i++)
        {
            var e = ico.AsSpan(6 + 16 * i, 16);
            var (size, data, offset) = expected[i];
            Assert.Equal(size, e[0]);
            Assert.Equal(size, e[1]);
            Assert.Equal(0, e[2]);
            Assert.Equal(0, e[3]);
            Assert.Equal(1, BinaryPrimitives.ReadUInt16LittleEndian(e[4..]));
            Assert.Equal(32, BinaryPrimitives.ReadUInt16LittleEndian(e[6..]));
            Assert.Equal((uint)data.Length, BinaryPrimitives.ReadUInt32LittleEndian(e[8..]));
            Assert.Equal((uint)offset, BinaryPrimitives.ReadUInt32LittleEndian(e[12..]));
            Assert.Equal(data, ico.AsSpan(offset, data.Length).ToArray());
        }
    }

    [Fact]
    public void Ico_writer_refuses_bad_sizes()
    {
        Assert.Throws<ArgumentException>(() => SiteIconImages.WriteIco([]));
        Assert.Throws<ArgumentOutOfRangeException>(() => SiteIconImages.WriteIco([(257, [1])]));
    }

    [Fact]
    public void Makes_every_file_at_its_size()
    {
        var (set, error) = SiteIconImages.Make(Picture(600, 600));
        Assert.Null(error);
        Assert.NotNull(set);
        Assert.Equal(SiteIconImages.Names.Order(), set.Files.Keys.Order());
        Assert.Matches("^[0-9a-f]{16}$", set.Version);

        foreach (var (name, size) in SiteIconImages.PngSizes)
        {
            var png = set.Files[name];
            Assert.Equal(PngSignature, png[..8]);
            using var bmp = Decode(png);
            Assert.Equal(size, bmp.Width);
            Assert.Equal(size, bmp.Height);
        }

        var ico = set.Files[SiteIconImages.Favicon];
        Assert.Equal(3, BinaryPrimitives.ReadUInt16LittleEndian(ico.AsSpan(4)));
        for (var i = 0; i < 3; i++)
        {
            var e = ico.AsSpan(6 + 16 * i, 16);
            var len = (int)BinaryPrimitives.ReadUInt32LittleEndian(e[8..]);
            var off = (int)BinaryPrimitives.ReadUInt32LittleEndian(e[12..]);
            using var bmp = Decode(ico.AsSpan(off, len).ToArray());
            Assert.Equal(SiteIconImages.IcoSizes[i], e[0]);
            Assert.Equal(SiteIconImages.IcoSizes[i], bmp.Width);
            Assert.Equal(SiteIconImages.IcoSizes[i], bmp.Height);
        }
    }

    [Fact]
    public void Same_picture_same_version()
    {
        var bytes = Picture(300, 300);
        Assert.Equal(SiteIconImages.Make(bytes).Set!.Version, SiteIconImages.Make(bytes).Set!.Version);
        Assert.NotEqual(SiteIconImages.Make(bytes).Set!.Version, SiteIconImages.Make(Picture(301, 300)).Set!.Version);
    }

    [Theory]
    [InlineData(1200, 400)] // wide: the middle third stays
    [InlineData(400, 1200)] // tall
    [InlineData(3000, 2100)] // large: halved before cropping
    public void Crops_the_centred_square(int w, int h)
    {
        var (set, _) = SiteIconImages.Make(Picture(w, h));
        using var bmp = Decode(set!.Files["icon-512.png"]);
        Assert.Equal(512, bmp.Width);
        Assert.Equal(512, bmp.Height);
        // The green square is in the middle; a wide picture keeps red on the left and blue on the right.
        Assert.Equal(SKColors.Lime, bmp.GetPixel(256, 256));
        if (w > h)
        {
            Assert.Equal(SKColors.Red, bmp.GetPixel(10, 10));
            Assert.Equal(SKColors.Blue, bmp.GetPixel(500, 10));
        }
    }

    [Fact]
    public void Enlarges_small_pictures()
    {
        var (set, error) = SiteIconImages.Make(Picture(64, 48));
        Assert.Null(error);
        using var bmp = Decode(set!.Files["icon-512.png"]);
        Assert.Equal(512, bmp.Width);
    }

    [Theory]
    [InlineData(SKEncodedImageFormat.Jpeg)]
    [InlineData(SKEncodedImageFormat.Webp)]
    public void Takes_jpeg_and_webp(SKEncodedImageFormat format)
    {
        var (set, error) = SiteIconImages.Make(Picture(200, 100, format));
        Assert.Null(error);
        Assert.NotNull(set);
    }

    [Fact]
    public void Takes_the_first_frame_of_a_gif()
    {
        var (set, error) = SiteIconImages.Make(Gif(64, 64, frames: [0, 1])); // red, then blue
        Assert.Null(error);
        using var bmp = Decode(set!.Files["icon-32.png"]);
        Assert.Equal(SKColors.Red, bmp.GetPixel(16, 16));
    }

    [Fact]
    public void Apple_touch_icon_is_opaque_on_white()
    {
        var (set, _) = SiteIconImages.Make(Picture(200, 200, transparent: true));
        var png = set!.Files[SiteIconImages.AppleTouch];
        Assert.Equal(2, png[25]); // IHDR colour type 2: RGB, no alpha
        using var bmp = Decode(png);
        Assert.Equal(SKColors.White, bmp.GetPixel(2, 2));
        using var icon = Decode(set.Files["icon-192.png"]);
        Assert.Equal(0, icon.GetPixel(2, 2).Alpha); // the others keep transparency
    }

    [Fact]
    public void Output_carries_no_metadata_of_the_upload()
    {
        // A PNG with a tEXt chunk after IHDR.
        var png = Picture(100, 100);
        var text = "Comment\0secret-marker"u8.ToArray();
        var chunk = new byte[12 + text.Length];
        BinaryPrimitives.WriteUInt32BigEndian(chunk, (uint)text.Length);
        "tEXt"u8.CopyTo(chunk.AsSpan(4));
        text.CopyTo(chunk, 8);
        BinaryPrimitives.WriteUInt32BigEndian(chunk.AsSpan(8 + text.Length), Crc32Compat.Hash(chunk.AsSpan(4, 4 + text.Length)));
        var withText = png[..33].Concat(chunk).Concat(png[33..]).ToArray();

        var (set, error) = SiteIconImages.Make(withText);
        Assert.Null(error);
        foreach (var file in set!.Files.Values)
            Assert.DoesNotContain("secret-marker", System.Text.Encoding.Latin1.GetString(file));
    }

    [Fact]
    public void Refuses_garbage_and_other_formats()
    {
        Assert.Equal(SiteIconImages.InvalidCode, SiteIconImages.Make("not an image at all"u8.ToArray()).Error);
        Assert.Equal(SiteIconImages.InvalidCode, SiteIconImages.Make([]).Error);
        var png = Picture(100, 100);
        Assert.Equal(SiteIconImages.InvalidCode, SiteIconImages.Make(png[..60]).Error); // truncated
        Assert.Equal(SiteIconImages.InvalidCode, SiteIconImages.Make(SiteIconStore.DefaultFile(SiteIconImages.Favicon)).Error); // ICO is not taken from uploads
    }

    [Fact]
    public void Refuses_too_small()
    {
        Assert.Equal("icon.too_small|48", SiteIconImages.Make(Picture(47, 300)).Error);
        Assert.Null(SiteIconImages.Make(Picture(48, 48)).Error);
    }

    [Fact]
    public void Refuses_too_large_from_the_header_alone()
    {
        // Only the header says 9000 × 100 (or 7000 × 7000): refused before any pixel is decoded.
        Assert.Equal("icon.too_large|8192|40", SiteIconImages.Make(PngHeader(9000, 100)).Error);
        Assert.Equal("icon.too_large|8192|40", SiteIconImages.Make(PngHeader(7000, 7000)).Error);
        Assert.Equal("icon.file_too_large|5", SiteIconImages.Make(new byte[SiteIconImages.MaxBytes + 1]).Error);
    }

    [Fact]
    public void Built_in_icon_files_have_their_sizes()
    {
        foreach (var (name, size) in SiteIconImages.PngSizes)
        {
            var png = SiteIconStore.DefaultFile(name);
            Assert.Equal(PngSignature, png[..8]);
            using var bmp = Decode(png);
            Assert.Equal(size, bmp.Width);
            Assert.Equal(size, bmp.Height);
            var centre = bmp.GetPixel(size / 2, size / 2);
            if (name == SiteIconImages.AppleTouch)
            {
                Assert.Equal(2, png[25]); // RGB: a full opaque square, iOS rounds it
                Assert.Equal(DefaultIcon.Accent, bmp.GetPixel(0, 0));
            }
            else
            {
                Assert.Equal(0, bmp.GetPixel(0, 0).Alpha); // rounded corner
                Assert.Equal(DefaultIcon.Accent, bmp.GetPixel(size / 2, 1)); // the square's edge
            }
        }

        var ico = SiteIconStore.DefaultFile(SiteIconImages.Favicon);
        Assert.Equal(3, BinaryPrimitives.ReadUInt16LittleEndian(ico.AsSpan(4)));
        for (var i = 0; i < 3; i++)
        {
            var e = ico.AsSpan(6 + 16 * i, 16);
            var len = (int)BinaryPrimitives.ReadUInt32LittleEndian(e[8..]);
            var off = (int)BinaryPrimitives.ReadUInt32LittleEndian(e[12..]);
            using var bmp = Decode(ico.AsSpan(off, len).ToArray());
            Assert.Equal(SiteIconImages.IcoSizes[i], e[0]);
            Assert.Equal(SiteIconImages.IcoSizes[i], bmp.Width);
        }
    }

    /// <summary>
    /// The embedded files are the design as <see cref="DefaultIcon"/> draws it. To redraw them (after
    /// changing the design): BYTELOG_WRITE_DEFAULT_ICON=backend/Bytelog.Api/Settings/DefaultIcon dotnet test.
    /// </summary>
    [Fact]
    public void Built_in_icon_is_the_feather_design()
    {
        var drawn = DefaultIcon.Files();
        if (Environment.GetEnvironmentVariable("BYTELOG_WRITE_DEFAULT_ICON") is { Length: > 0 } dir)
        {
            foreach (var (name, data) in drawn) File.WriteAllBytes(Path.Combine(dir, SiteIconStore.DefaultFiles[name]), data);
            return;
        }
        foreach (var name in SiteIconImages.PngSizes.Keys)
        {
            using var want = Decode(drawn[name]);
            using var have = Decode(SiteIconStore.DefaultFile(name));
            Assert.Equal(want.Width, have.Width);
            for (var y = 0; y < want.Height; y++)
                for (var x = 0; x < want.Width; x++)
                {
                    var (a, b) = (want.GetPixel(x, y), have.GetPixel(x, y));
                    Assert.True(Math.Abs(a.Red - b.Red) <= 8 && Math.Abs(a.Green - b.Green) <= 8 && Math.Abs(a.Blue - b.Blue) <= 8
                        && Math.Abs(a.Alpha - b.Alpha) <= 8, $"{name} ({x}, {y}): {a} vs {b}");
                }
        }
    }

    /// <summary>
    /// An animated GIF whose frames are each one colour of the palette (red, blue, lime, black). The
    /// LZW stream starts over every two pixels, so codes stay 3 bits wide and no table is needed.
    /// </summary>
    private static byte[] Gif(int w, int h, int[] frames)
    {
        var o = new List<byte>();
        o.AddRange("GIF89a"u8.ToArray());
        o.AddRange(BitConverter.GetBytes((ushort)w));
        o.AddRange(BitConverter.GetBytes((ushort)h));
        o.AddRange([0x91, 0, 0, 255, 0, 0, 0, 0, 255, 0, 255, 0, 0, 0, 0]);
        foreach (var colour in frames)
        {
            o.AddRange([0x21, 0xF9, 4, 0, 10, 0, 0, 0]);
            o.Add(0x2C);
            o.AddRange([0, 0, 0, 0]);
            o.AddRange(BitConverter.GetBytes((ushort)w));
            o.AddRange(BitConverter.GetBytes((ushort)h));
            o.Add(0);
            o.Add(2); // minimum code size: clear = 4, end = 5
            var codes = new List<int>();
            for (var i = 0; i < w * h; i++)
            {
                if (i % 2 == 0) codes.Add(4);
                codes.Add(colour);
            }
            codes.Add(5);
            var bytes = new List<byte>();
            int acc = 0, bits = 0;
            foreach (var code in codes)
            {
                acc |= code << bits;
                bits += 3;
                while (bits >= 8) { bytes.Add((byte)acc); acc >>= 8; bits -= 8; }
            }
            if (bits > 0) bytes.Add((byte)acc);
            foreach (var block in bytes.Chunk(255)) { o.Add((byte)block.Length); o.AddRange(block); }
            o.Add(0);
        }
        o.Add(0x3B);
        return [.. o];
    }

    /// <summary>Signature, IHDR (8-bit RGBA), a short IDAT and IEND: a valid header for a picture whose pixels are mostly missing.</summary>
    private static byte[] PngHeader(int w, int h)
    {
        var ihdr = new byte[13];
        BinaryPrimitives.WriteInt32BigEndian(ihdr, w);
        BinaryPrimitives.WriteInt32BigEndian(ihdr.AsSpan(4), h);
        ihdr[8] = 8;
        ihdr[9] = 6;
        // A bomb's IDAT: a little zlib that would inflate to far more; only its first bytes are here.
        using var ms = new MemoryStream();
        using (var z = new System.IO.Compression.ZLibStream(ms, System.IO.Compression.CompressionLevel.SmallestSize, leaveOpen: true))
            z.Write(new byte[1 << 20]);
        return [.. PngSignature, .. Chunk("IHDR", ihdr), .. Chunk("IDAT", ms.ToArray()), .. Chunk("IEND", [])];
    }

    private static byte[] Chunk(string type, byte[] data)
    {
        var chunk = new byte[12 + data.Length];
        BinaryPrimitives.WriteUInt32BigEndian(chunk, (uint)data.Length);
        System.Text.Encoding.ASCII.GetBytes(type).CopyTo(chunk, 4);
        data.CopyTo(chunk, 8);
        BinaryPrimitives.WriteUInt32BigEndian(chunk.AsSpan(8 + data.Length), Crc32Compat.Hash(chunk.AsSpan(4, 4 + data.Length)));
        return chunk;
    }
}

/// <summary>The CRC-32 PNG chunks carry (no package needed for twelve lines).</summary>
internal static class Crc32Compat
{
    private static readonly uint[] Table = Enumerable.Range(0, 256).Select(n =>
    {
        var c = (uint)n;
        for (var k = 0; k < 8; k++) c = (c & 1) != 0 ? 0xEDB88320u ^ (c >> 1) : c >> 1;
        return c;
    }).ToArray();

    public static uint Hash(ReadOnlySpan<byte> data)
    {
        var c = 0xFFFFFFFFu;
        foreach (var b in data) c = Table[(c ^ b) & 0xFF] ^ (c >> 8);
        return c ^ 0xFFFFFFFFu;
    }
}

/// <summary>
/// The built-in site icon: the site's mark (Font Awesome's solid "feather", as in the header brand)
/// in white, centred at 60 % of the canvas, on a square of the site's accent colour (--accent, light)
/// with 22 % rounded corners; the apple-touch icon is the full square, opaque.
/// </summary>
internal static class DefaultIcon
{
    public static readonly SKColor Accent = new(0x8a, 0x4b, 0x2a);

    /// <summary>
    /// Font Awesome Free 6 solid "feather" (faFeather.icon[4]; viewBox 512 × 512), by Fonticons, Inc.,
    /// CC BY 4.0 (https://fontawesome.com/license/free).
    /// </summary>
    private const string Feather =
        "M352 0c41 0 80.3 16.3 109.2 45.2l5.5 5.5c29 29 45.3 68.3 45.3 109.2 0 24.1-5.7 47.6-16.2 68.8-1.9 3.7-5.3 6.5-9.3 7.7L374.5 270" +
        "c-3.9 1.2-6.5 4.7-6.5 8.8 0 5.1 4.1 9.2 9.2 9.2l32.2 0c14.3 0 21.4 17.2 11.3 27.3l-22.4 22.4c-1.9 1.9-4.2 3.2-6.7 4l-81 24.3" +
        "c-3.9 1.2-6.5 4.7-6.5 8.8 0 5.1 4.1 9.2 9.2 9.2 13.2 0 18.9 15.7 7.8 22.9-41.1 26.6-89.3 41.1-139 41.1l-86 0-48 48" +
        "c-8.8 8.8-23.2 8.8-32 0s-8.8-23.2 0-32L256 224c8.8-8.8 8.8-23.2 0-32s-23.2-8.8-32 0L79.5 336.5c-5.7 5.7-15.5 1.7-15.5-6.4 " +
        "0-67.9 27-133 75-181L242.8 45.2C271.7 16.3 311 0 352 0z";

    public static SKImage Render(int size, bool rounded)
    {
        var info = rounded
            ? new SKImageInfo(size, size, SKColorType.Rgba8888, SKAlphaType.Premul)
            : new SKImageInfo(size, size, SKColorType.Rgb888x, SKAlphaType.Opaque);
        using var surface = SKSurface.Create(info);
        var c = surface.Canvas;
        c.Clear(rounded ? SKColors.Transparent : Accent);
        if (rounded)
        {
            using var square = new SKPaint { Color = Accent, IsAntialias = true };
            c.DrawRoundRect(new SKRect(0, 0, size, size), size * 0.22f, size * 0.22f, square);
        }
        using var path = SKPath.ParseSvgPathData(Feather);
        var bounds = path.TightBounds;
        c.Translate(size / 2f, size / 2f);
        c.Scale(size * 0.6f / Math.Max(bounds.Width, bounds.Height));
        c.Translate(-bounds.MidX, -bounds.MidY);
        using var glyph = new SKPaint { Color = SKColors.White, IsAntialias = true };
        c.DrawPath(path, glyph);
        c.Flush();
        return surface.Snapshot();
    }

    /// <summary>Every file of the built-in icon, by public name.</summary>
    public static Dictionary<string, byte[]> Files()
    {
        static byte[] Png(SKImage image)
        {
            using (image)
            using (var data = image.Encode(SKEncodedImageFormat.Png, 100)) return data.ToArray();
        }
        var files = SiteIconImages.PngSizes.ToDictionary(p => p.Key, p => Png(Render(p.Value, rounded: p.Key != SiteIconImages.AppleTouch)));
        files[SiteIconImages.Favicon] = SiteIconImages.WriteIco(SiteIconImages.IcoSizes.Select(s => (s, Png(Render(s, rounded: true)))).ToList());
        return files;
    }
}
