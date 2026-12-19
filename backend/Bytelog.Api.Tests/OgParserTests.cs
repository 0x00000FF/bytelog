using System.Text;
using Bytelog.Api.LinkPreviews;
using SkiaSharp;

namespace Bytelog.Api.Tests;

public class OgParserTests
{
    private static readonly Uri Base = new("https://blog.example.com/posts/hello?x=1");

    private static PageMeta Parse(string html) => OgParser.ParseText(html, Base);

    [Fact]
    public void Reads_open_graph_tags()
    {
        var m = Parse("""
            <!doctype html><html><head>
            <title>Plain title</title>
            <meta property="og:title" content="OG title">
            <meta property="og:description" content="OG description">
            <meta property="og:site_name" content="Example Blog">
            <meta property="og:image" content="https://cdn.example.com/a.png">
            <meta name="description" content="meta description">
            </head><body><meta property="og:title" content="not this"></body></html>
            """);
        Assert.Equal("OG title", m.Title);
        Assert.Equal("OG description", m.Description);
        Assert.Equal("Example Blog", m.SiteName);
        Assert.Equal("https://cdn.example.com/a.png", m.Image!.AbsoluteUri);
    }

    [Fact]
    public void Falls_back_to_twitter_cards()
    {
        var m = Parse("""
            <head><meta name="twitter:title" content="TW title"><meta name="twitter:description" content="TW desc">
            <meta name="twitter:image" content="/img/card.jpg"><title>Plain</title></head>
            """);
        Assert.Equal("TW title", m.Title);
        Assert.Equal("TW desc", m.Description);
        Assert.Equal("https://blog.example.com/img/card.jpg", m.Image!.AbsoluteUri);
        Assert.Null(m.SiteName);
    }

    [Fact]
    public void Falls_back_to_title_and_meta_description()
    {
        var m = Parse("<HEAD><TITLE>  The\n  page   title </TITLE><META NAME=Description CONTENT='About this page'></HEAD>");
        Assert.Equal("The page title", m.Title);
        Assert.Equal("About this page", m.Description);
        Assert.Null(m.Image);
    }

    [Fact]
    public void Empty_og_values_fall_through()
    {
        Assert.Equal("second", Parse("<head><meta property='og:title' content='   '><meta property='og:title' content='second'><title>T</title></head>").Title);
        Assert.Equal("T", Parse("<head><meta property='og:title' content='&#32;'><meta name='twitter:title' content=''><title>T</title></head>").Title);
    }

    [Fact]
    public void Resolves_relative_og_image_against_the_final_url()
    {
        Assert.Equal("https://blog.example.com/posts/cover.png", Parse("<meta property=og:image content=cover.png>").Image!.AbsoluteUri);
        Assert.Equal("https://img.example.net/x.png", Parse("<meta property=og:image content=//img.example.net/x.png>").Image!.AbsoluteUri);
        Assert.Equal("https://blog.example.com/a.png?w=1&h=2", Parse("<meta property=og:image content=\"/a.png?w=1&amp;h=2\">").Image!.AbsoluteUri);
    }

    [Theory]
    [InlineData("javascript:alert(1)")]
    [InlineData("data:image/png;base64,AAAA")]
    [InlineData("file:///etc/passwd")]
    [InlineData("")]
    public void Ignores_non_web_images(string url)
        => Assert.Null(Parse($"<meta property=og:image content=\"{url}\">").Image);

    [Fact]
    public void Prefers_og_image_then_its_variants_then_twitter()
    {
        Assert.Equal("https://blog.example.com/secure.png",
            Parse("<meta name=twitter:image content=/tw.png><meta property=og:image:secure_url content=/secure.png>").Image!.AbsoluteUri);
    }

    [Fact]
    public void Decodes_entities_and_drops_controls()
    {
        var m = Parse("<title>Tom &amp; Jerry &#8212; &quot;fun&quot; &lt;3 &#x1F600; &nbsp;x</title>" +
                      "<meta property=og:description content=\"a&#10;b\u202Ec\">");
        Assert.Equal("Tom & Jerry — \"fun\" <3 😀 x", m.Title);
        Assert.Equal("a bc", m.Description);
    }

    [Fact]
    public void Entities_are_decoded_once()
        => Assert.Equal("&lt;b&gt;", Parse("<title>&amp;lt;b&amp;gt;</title>").Title);

    [Fact]
    public void Truncates_long_values()
    {
        var m = Parse($"<meta property=og:title content=\"{new string('가', 400)}\"><meta property=og:description content=\"{new string('a', 1200)}\">" +
                      $"<meta property=og:site_name content=\"{new string('s', 250)}\">");
        Assert.Equal(OgParser.MaxTitle, m.Title!.Length);
        Assert.Equal(OgParser.MaxDescription, m.Description!.Length);
        Assert.Equal(OgParser.MaxSiteName, m.SiteName!.Length);
    }

    [Fact]
    public void Truncation_keeps_surrogate_pairs_whole()
    {
        var title = new string('a', OgParser.MaxTitle - 1) + "😀😀";
        Assert.Equal(new string('a', OgParser.MaxTitle - 1), Parse($"<title>{title}</title>").Title);
    }

    [Fact]
    public void Skips_comments_scripts_and_styles()
    {
        var m = Parse("""
            <head><!-- <meta property="og:title" content="commented"> -->
            <script>var s = '<meta property="og:title" content="scripted">';</script>
            <style>/* <title>styled</title> */</style>
            <meta property="og:title" content="real"></head>
            """);
        Assert.Equal("real", m.Title);
    }

    [Fact]
    public void Tolerates_a_truncated_head()
    {
        var m = Parse("<html><head><title>Cut</title><meta property=\"og:description\" content=\"done\"><meta property=\"og:image\" content=\"https://x.exa");
        Assert.Equal("Cut", m.Title);
        Assert.Equal("done", m.Description);
        Assert.Null(m.Image);

        Assert.Equal("Unclosed title", Parse("<head><title>Unclosed title").Title);
        Assert.True(Parse("<head><meta property='og:title' content='never closed").IsEmpty);
    }

    [Fact]
    public void Attribute_quirks()
    {
        var m = Parse("<meta content='Content first' property='og:title'/><meta\nproperty = \"og:site_name\"\ncontent = \"Spaced\" >");
        Assert.Equal("Content first", m.Title);
        Assert.Equal("Spaced", m.SiteName);
    }

    // ---- bytes and charsets ----------------------------------------------------------------

    static OgParserTests() => Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);

    [Fact]
    public void Default_is_utf8()
    {
        var bytes = Encoding.UTF8.GetBytes("<title>한국어 제목</title>");
        Assert.Equal("한국어 제목", OgParser.Parse(bytes, null, Base).Title);
    }

    [Fact]
    public void Header_charset_wins_over_meta()
    {
        var html = "<meta charset=utf-8><title>한국어 제목</title>";
        var bytes = Encoding.GetEncoding(949).GetBytes(html);
        Assert.Equal("한국어 제목", OgParser.Parse(bytes, "EUC-KR", Base).Title);
    }

    [Fact]
    public void Meta_charset_euc_kr()
    {
        var bytes = Encoding.GetEncoding(949).GetBytes("<html><head><meta charset=\"euc-kr\"><title>똠방각하</title></head>");
        Assert.Equal("똠방각하", OgParser.Parse(bytes, null, Base).Title); // 똠 is only in CP949, not strict EUC-KR
    }

    [Fact]
    public void Meta_http_equiv_shift_jis()
    {
        var bytes = Encoding.GetEncoding(932).GetBytes(
            "<head><meta http-equiv=\"Content-Type\" content=\"text/html; charset=Shift_JIS\"><title>日本語のタイトル</title></head>");
        Assert.Equal("日本語のタイトル", OgParser.Parse(bytes, null, Base).Title);
    }

    [Fact]
    public void Latin1_label_means_windows_1252()
    {
        var bytes = Encoding.GetEncoding(1252).GetBytes("<meta charset=iso-8859-1><title>Caf\u00e9 \u20ac</title>");
        Assert.Equal("Café €", OgParser.Parse(bytes, null, Base).Title);
    }

    [Fact]
    public void Bom_wins()
    {
        var bytes = new byte[] { 0xEF, 0xBB, 0xBF }.Concat(Encoding.UTF8.GetBytes("<title>BOM 제목</title>")).ToArray();
        Assert.Equal("BOM 제목", OgParser.Parse(bytes, "windows-1252", Base).Title);
    }

    [Fact]
    public void Unknown_charsets_fall_back_to_utf8()
    {
        var bytes = Encoding.UTF8.GetBytes("<meta charset=bogus-charset><title>제목</title>");
        Assert.Equal("제목", OgParser.Parse(bytes, "also-bogus", Base).Title);
        Assert.Equal("제목", OgParser.Parse(Encoding.UTF8.GetBytes("<meta charset=utf-16><title>제목</title>"), null, Base).Title);
    }

    [Theory]
    [InlineData("text/html; charset=EUC-KR", "EUC-KR")]
    [InlineData("text/html;charset=\"utf-8\"", "utf-8")]
    [InlineData("text/html", null)]
    public void Charset_of_content_type(string value, string? expected) => Assert.Equal(expected, OgParser.CharsetOf(value));

    [Theory]
    [InlineData("<html><head><title>x</title></head><body>", 34)]
    [InlineData("<html><HEAD><title>x</title></HEAD >", 34)]
    [InlineData("<html><body>", 6)]
    [InlineData("<html><head><title>x", -1)]
    public void Finds_the_end_of_the_head(string html, int expected)
        => Assert.Equal(expected, OgParser.FindHeadEnd(Encoding.ASCII.GetBytes(html)));

    // ---- thumbnails ------------------------------------------------------------------------

    private static byte[] Png(int w, int h)
    {
        using var bmp = new SKBitmap(w, h);
        using (var canvas = new SKCanvas(bmp)) canvas.Clear(SKColors.CornflowerBlue);
        using var img = SKImage.FromBitmap(bmp);
        return img.Encode(SKEncodedImageFormat.Png, 100).ToArray();
    }

    [Fact]
    public void Thumbnails_are_webp_at_most_1200_wide_keeping_aspect()
    {
        var t = Thumbnail.Make(Png(2400, 1260))!;
        Assert.Equal("image/webp", t.ContentType);
        Assert.Equal((1200, 630), (t.Width, t.Height));
        using var codec = SKCodec.Create(SKData.CreateCopy(t.Data));
        Assert.Equal(SKEncodedImageFormat.Webp, codec.EncodedFormat);
        Assert.Equal((1200, 630), (codec.Info.Width, codec.Info.Height));
    }

    [Fact]
    public void Small_images_keep_their_size()
    {
        var t = Thumbnail.Make(Png(64, 32))!;
        Assert.Equal((64, 32), (t.Width, t.Height));
    }

    [Fact]
    public void Garbage_is_no_thumbnail()
    {
        Assert.Null(Thumbnail.Make(Encoding.UTF8.GetBytes("<svg xmlns='http://www.w3.org/2000/svg'/>")));
        Assert.Null(Thumbnail.Make([]));
    }

    [Fact]
    public void Decompression_bombs_are_refused_from_the_header()
    {
        // Valid PNG headers whose pixels would take gigabytes: the codec sees the size without decoding.
        foreach (var (w, h) in new[] { (20000, 20000), (16385, 10), (8000, 6000) })
        {
            var bomb = PngBomb(w, h);
            using (var codec = SKCodec.Create(SKData.CreateCopy(bomb)))
                Assert.Equal((w, h), (codec.Info.Width, codec.Info.Height));
            Assert.Null(Thumbnail.Make(bomb));
        }
    }

    /// <summary>Signature, IHDR, the first bytes of an IDAT and IEND: a PNG that claims w × h pixels.</summary>
    private static byte[] PngBomb(int w, int h)
    {
        var ihdr = new byte[13];
        System.Buffers.Binary.BinaryPrimitives.WriteInt32BigEndian(ihdr.AsSpan(0), w);
        System.Buffers.Binary.BinaryPrimitives.WriteInt32BigEndian(ihdr.AsSpan(4), h);
        ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
        using var zlib = new MemoryStream();
        using (var z = new System.IO.Compression.ZLibStream(zlib, System.IO.Compression.CompressionLevel.Fastest, leaveOpen: true))
            z.Write(new byte[4096]);
        using var png = new MemoryStream();
        png.Write([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        Chunk(png, "IHDR", ihdr);
        Chunk(png, "IDAT", zlib.ToArray());
        Chunk(png, "IEND", []);
        return png.ToArray();
    }

    private static void Chunk(Stream s, string type, byte[] data)
    {
        var buf = new byte[4];
        System.Buffers.Binary.BinaryPrimitives.WriteInt32BigEndian(buf, data.Length);
        s.Write(buf);
        var typed = Encoding.ASCII.GetBytes(type).Concat(data).ToArray();
        s.Write(typed);
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(buf, Crc32(typed));
        s.Write(buf);
    }

    private static uint Crc32(byte[] data)
    {
        var crc = 0xFFFFFFFFu;
        foreach (var b in data)
        {
            crc ^= b;
            for (var k = 0; k < 8; k++) crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xEDB88320u : crc >> 1;
        }
        return ~crc;
    }
}
