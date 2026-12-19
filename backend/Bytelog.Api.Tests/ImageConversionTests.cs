using System.Security.Cryptography;
using System.Text;
using Bytelog.Api.Files;
using Microsoft.AspNetCore.Hosting;
using ImageMagick;
using ImageMagick.Drawing;

namespace Bytelog.Api.Tests;

/// <summary>
/// Phone and new-format pictures: what the sniffer names them, and how uploads are stored
/// (HEIC/HEIF/JPEG XL as JPEG with the orientation applied, colour profile kept and no location;
/// AVIF kept unless it carries a location; decode bombs refused).
/// Fixtures/photo.heic is self-made: a generated gradient with a red mark in its top-left corner,
/// an Adobe RGB profile, camera EXIF with GPS, EXIF Orientation 6 and an irot box turning it a
/// quarter clockwise (as an iPhone stores a portrait photo).
/// </summary>
public class ImageConversionTests
{
    private static readonly ImageOptions Defaults = new();
    private static byte[] Fixture(string name) => File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "Fixtures", name));

    private static byte[] Ftyp(string major, params string[] compatible)
    {
        var size = 16 + 4 * compatible.Length;
        var head = new byte[Math.Max(size, 32)];
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(head, (uint)size);
        Encoding.ASCII.GetBytes("ftyp").CopyTo(head, 4);
        Encoding.ASCII.GetBytes(major).CopyTo(head, 8);
        for (var i = 0; i < compatible.Length; i++) Encoding.ASCII.GetBytes(compatible[i]).CopyTo(head, 16 + 4 * i);
        return head;
    }

    [Theory]
    [InlineData("heic"), InlineData("heix"), InlineData("heim"), InlineData("heis"), InlineData("hevc"), InlineData("hevx"), InlineData("mif1"), InlineData("msf1")]
    public void HeifBrandsAreHeic(string brand) => Assert.Equal("image/heic", ContentSniffer.Sniff(Ftyp(brand, "mif1", "heic")));

    [Theory]
    [InlineData("avif"), InlineData("avis")]
    public void AvifBrandsAreAvif(string brand) => Assert.Equal("image/avif", ContentSniffer.Sniff(Ftyp(brand, "mif1", "miaf")));

    [Fact]
    public void Mif1NamingAvifIsAvif() => Assert.Equal("image/avif", ContentSniffer.Sniff(Ftyp("mif1", "mif1", "avif", "miaf")));

    [Fact]
    public void JpegXlCodestreamAndContainer()
    {
        Assert.Equal("image/jxl", ContentSniffer.Sniff([0xFF, 0x0A, 0xFA, 0x7F, 0x01]));
        Assert.Equal("image/jxl", ContentSniffer.Sniff([0x00, 0x00, 0x00, 0x0C, 0x4A, 0x58, 0x4C, 0x20, 0x0D, 0x0A, 0x87, 0x0A, 0, 0, 0, 0x14]));
    }

    [Fact]
    public void QuickTimeIsPlayedAsMp4() => Assert.Equal("video/mp4", ContentSniffer.Sniff(Ftyp("qt  ", "qt  ")));

    [Fact]
    public void AvifIsShownInlineHeicIsNot()
    {
        Assert.True(ContentSniffer.IsInlineSafe("image/avif"));
        Assert.False(ContentSniffer.IsInlineSafe("image/heic"));
        Assert.False(ContentSniffer.IsInlineSafe("image/jxl"));
    }

    [Fact]
    public void TheFixtureIsAnIphoneStylePortraitHeic()
    {
        var bytes = Fixture("photo.heic");
        Assert.Equal("image/heic", ContentSniffer.Sniff(bytes.AsSpan(0, 64)));
        using var raw = new MagickImage(bytes);
        Assert.Equal(6, (int)raw.GetExifProfile()!.GetValue(ExifTag.Orientation)!.Value);
        Assert.NotNull(raw.GetExifProfile()!.GetValue(ExifTag.GPSLatitude));
    }

    [Fact]
    public void HeicBecomesJpegTurnedUprightWithItsProfileAndNoLocation()
    {
        var result = ImageConversion.Convert(Fixture("photo.heic"), "image/heic", Defaults)!;
        Assert.Equal("image/jpeg", result.ContentType);
        Assert.Equal(".jpg", result.Extension);
        Assert.Equal("image/jpeg", ContentSniffer.Sniff(result.Bytes));

        using var jpeg = new MagickImage(result.Bytes);
        // A quarter clockwise: 320×240 stored, 240×320 shown, the red mark now top right.
        Assert.Equal(240u, jpeg.Width);
        Assert.Equal(320u, jpeg.Height);
        var corner = jpeg.GetPixels().GetPixel(230, 10).ToColor()!;
        Assert.True(corner.R > 200 && corner.G < 80 && corner.B < 80, $"top right should be red, was {corner}");
        var other = jpeg.GetPixels().GetPixel(10, 10).ToColor()!;
        Assert.False(other.R > 200 && other.G < 80 && other.B < 80, "top left should not be red");

        var exif = jpeg.GetExifProfile()!;
        Assert.Equal(1, (int)exif.GetValue(ExifTag.Orientation)!.Value);
        Assert.Equal("Bytelog", exif.GetValue(ExifTag.Make)!.Value);
        Assert.DoesNotContain(exif.Values, v => v.Tag.ToString().StartsWith("GPS", StringComparison.Ordinal));
        Assert.Null(exif.GetValue(ExifTag.MakerNote));
        Assert.Equal("Adobe RGB (1998)", jpeg.GetColorProfile()?.Description);
        Assert.False(jpeg.HasProfile("xmp"));
    }

    [Fact]
    public void TheConvertedPhotosCameraFactsAreRead()
    {
        var jpeg = ImageConversion.Convert(Fixture("photo.heic"), "image/heic", Defaults)!.Bytes;
        var exif = ImageConversion.ReadExif(jpeg, Defaults)!;
        Assert.Equal("Bytelog", exif.Make);
        Assert.Equal("TestCam 1", exif.Model);
        Assert.Equal("TestLens 24mm f/1.8", exif.Lens);
        Assert.Equal(24, exif.FocalLength);
        Assert.Equal(1.8, exif.FNumber);
        Assert.Equal(0.004, exif.ExposureTime);
        Assert.Equal(200, exif.Iso);
        Assert.Equal("2024-05-01T12:34:56", exif.TakenAt);
    }

    private static ExifProfile CameraWithGps(ushort orientation)
    {
        var exif = new ExifProfile();
        exif.SetValue(ExifTag.Make, "Bytelog");
        exif.SetValue(ExifTag.Model, "TestCam 2");
        exif.SetValue(ExifTag.Orientation, orientation);
        exif.SetValue(ExifTag.GPSLatitudeRef, "N");
        exif.SetValue(ExifTag.GPSLatitude, [new Rational(37, 1), new Rational(33, 1), new Rational(0, 1)]);
        exif.SetValue(ExifTag.GPSLongitudeRef, "E");
        exif.SetValue(ExifTag.GPSLongitude, [new Rational(126, 1), new Rational(58, 1), new Rational(0, 1)]);
        return exif;
    }

    private static MagickImage Marked(uint width, uint height)
    {
        var image = new MagickImage(new MagickColor("#2a6fdb"), width, height);
        image.Draw(new Drawables().FillColor(MagickColors.Red).Rectangle(0, 0, width / 5.0, height / 6.0));
        return image;
    }

    [Fact]
    public void AvifWithALocationIsWrittenAgainWithoutIt()
    {
        using var image = Marked(64, 48);
        image.SetProfile(CameraWithGps(1));
        image.Format = MagickFormat.Avif;
        var avif = image.ToByteArray();
        Assert.Equal("image/avif", ContentSniffer.Sniff(avif));

        var result = ImageConversion.Convert(avif, "image/avif", Defaults);
        Assert.NotNull(result);
        Assert.Equal("image/avif", result!.ContentType);
        Assert.Equal("image/avif", ContentSniffer.Sniff(result.Bytes));
        using var back = new MagickImage(result.Bytes);
        Assert.Equal(64u, back.Width);
        var exif = back.GetExifProfile();
        Assert.True(exif is null || !exif.Values.Any(v => v.Tag.ToString().StartsWith("GPS", StringComparison.Ordinal)));
    }

    [Fact]
    public void AvifWithoutALocationIsKeptAsItIs()
    {
        using var image = Marked(64, 48);
        image.Format = MagickFormat.Avif;
        Assert.Null(ImageConversion.Convert(image.ToByteArray(), "image/avif", Defaults));
    }

    [Fact]
    public void JpegXlBecomesJpegWithItsOrientationApplied()
    {
        using var image = Marked(80, 40);
        image.SetProfile(CameraWithGps(6));
        image.Orientation = Orientation.RightTop;
        image.Format = MagickFormat.Jxl;
        var jxl = image.ToByteArray();
        Assert.Equal("image/jxl", ContentSniffer.Sniff(jxl));

        var result = ImageConversion.Convert(jxl, "image/jxl", Defaults)!;
        Assert.Equal("image/jpeg", result.ContentType);
        using var jpeg = new MagickImage(result.Bytes);
        Assert.Equal(40u, jpeg.Width);
        Assert.Equal(80u, jpeg.Height);
        var exif = jpeg.GetExifProfile();
        Assert.True(exif is null || (int)(exif.GetValue(ExifTag.Orientation)?.Value ?? 1) == 1);
        Assert.True(exif is null || !exif.Values.Any(v => v.Tag.ToString().StartsWith("GPS", StringComparison.Ordinal)));
    }

    [Fact]
    public void TooManyPixelsAreRefusedBeforeDecoding()
    {
        var e = Assert.Throws<ImageDecodeException>(() =>
            ImageConversion.Convert(Fixture("photo.heic"), "image/heic", new ImageOptions { MaxPixels = 50_000 }));
        Assert.StartsWith("file.image_too_large", e.Code);
    }

    [Fact]
    public void GarbageNamedHeicIsADecodeError()
    {
        var bytes = Ftyp("heic", "mif1", "heic").Concat(RandomNumberGenerator.GetBytes(512)).ToArray();
        var e = Assert.Throws<ImageDecodeException>(() => ImageConversion.Convert(bytes, "image/heic", Defaults));
        Assert.Equal("file.image_decode", e.Code);
    }

    [Fact]
    public void OtherPicturesAreLeftAlone() => Assert.Null(ImageConversion.Convert([0xFF, 0xD8, 0xFF], "image/jpeg", Defaults));

    [Theory]
    [InlineData("IMG_0001.HEIC", ".jpg", "IMG_0001.jpg")]
    [InlineData("photo.jxl", ".jpg", "photo.jpg")]
    [InlineData(".heic", ".jpg", "image.jpg")]
    public void ConvertedNamesGetTheNewExtension(string name, string ext, string expected) =>
        Assert.Equal(expected, FileEndpoints.WithExtension(name, ext));

    [Fact]
    public async Task ReplacingAStoredFileReportsTheNewBytes()
    {
        var root = Path.Combine(Path.GetTempPath(), "bytelog-img-" + Guid.NewGuid().ToString("N"));
        try
        {
            var storage = new FileStorage(Microsoft.Extensions.Options.Options.Create(new FileStorageOptions { Path = root }), new TestEnv(root));
            var id = Guid.NewGuid();
            await using (var s = new MemoryStream(Fixture("photo.heic"))) await storage.SaveAsync(id, s, default);
            var jpeg = ImageConversion.Convert(Fixture("photo.heic"), "image/heic", Defaults)!.Bytes;
            var stored = await storage.ReplaceAsync(id, jpeg, default);
            Assert.Equal(jpeg.Length, stored.Size);
            Assert.Equal(SHA256.HashData(jpeg), stored.Sha256);
            Assert.Equal(jpeg, await storage.ReadAllAsync(id, default));
            Assert.Empty(Directory.GetFiles(root, "*.tmp-*", SearchOption.AllDirectories));
        }
        finally { Directory.Delete(root, true); }
    }

    private sealed class TestEnv(string root) : IWebHostEnvironment
    {
        public string WebRootPath { get; set; } = root;
        public Microsoft.Extensions.FileProviders.IFileProvider WebRootFileProvider { get; set; } = null!;
        public string ApplicationName { get; set; } = "test";
        public Microsoft.Extensions.FileProviders.IFileProvider ContentRootFileProvider { get; set; } = null!;
        public string ContentRootPath { get; set; } = root;
        public string EnvironmentName { get; set; } = "Test";
    }
}
