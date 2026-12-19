using System.Globalization;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using Bytelog.Api.Text;

namespace Bytelog.Api.LinkPreviews;

/// <summary>What a page's head says about itself. Image is an absolute http(s) URL, not yet checked.</summary>
public sealed record PageMeta(string? Title, string? Description, string? SiteName, Uri? Image)
{
    public bool IsEmpty => Title is null && Description is null && SiteName is null && Image is null;
}

/// <summary>
/// A small, tolerant reader of an HTML page's head: Open Graph tags, their Twitter card
/// fallbacks, &lt;title&gt; and &lt;meta name=description&gt;. It never runs or loads anything;
/// broken or cut-off markup yields whatever was readable.
/// </summary>
public static partial class OgParser
{
    public const int MaxTitle = 300;
    public const int MaxDescription = 1000;
    public const int MaxSiteName = 200;

    /// <summary>How far into the page the meta charset prescan looks.</summary>
    private const int PrescanBytes = 64 * 1024;

    static OgParser() => Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);

    public static PageMeta Parse(ReadOnlySpan<byte> html, string? headerCharset, Uri baseUri)
    {
        var encoding = DetectEncoding(html, headerCharset, out var bomLength);
        return ParseText(encoding.GetString(html[bomLength..]), baseUri);
    }

    /// <summary>
    /// The page's encoding as a browser would pick it: byte order mark, then the Content-Type
    /// header's charset, then &lt;meta charset&gt; or &lt;meta http-equiv=content-type&gt;, else UTF-8.
    /// </summary>
    public static Encoding DetectEncoding(ReadOnlySpan<byte> html, string? headerCharset, out int bomLength)
    {
        bomLength = 0;
        if (html.StartsWith((ReadOnlySpan<byte>)[0xEF, 0xBB, 0xBF])) { bomLength = 3; return new UTF8Encoding(false); }
        if (html.StartsWith((ReadOnlySpan<byte>)[0xFF, 0xFE])) { bomLength = 2; return Encoding.Unicode; }
        if (html.StartsWith((ReadOnlySpan<byte>)[0xFE, 0xFF])) { bomLength = 2; return Encoding.BigEndianUnicode; }

        if (Lookup(headerCharset) is { } fromHeader) return fromHeader;

        var head = Encoding.Latin1.GetString(html[..Math.Min(html.Length, PrescanBytes)]);
        string? declared = null;
        ScanTags(head, (name, attrs) =>
        {
            if (name != "meta") return true;
            string? found = null;
            if (attrs.TryGetValue("charset", out var cs)) found = cs;
            else if (attrs.TryGetValue("http-equiv", out var eq) && eq.Trim().Equals("content-type", StringComparison.OrdinalIgnoreCase)
                     && attrs.TryGetValue("content", out var content))
                found = CharsetOf(content);
            if (Lookup(found) is null) return true; // keep looking
            declared = found;
            return false;
        }, _ => { });
        // A page that says UTF-16 in ASCII bytes isn't UTF-16 (the HTML standard reads it as UTF-8).
        if (Lookup(declared) is { } fromMeta && fromMeta.CodePage is not (1200 or 1201)) return fromMeta;
        return new UTF8Encoding(false);
    }

    /// <summary>The charset parameter of a Content-Type value, if any.</summary>
    public static string? CharsetOf(string? contentType)
    {
        if (contentType is null) return null;
        var m = CharsetParam().Match(contentType);
        return m.Success ? m.Groups[1].Value : null;
    }

    private static Encoding? Lookup(string? label)
    {
        var name = label?.Trim().Trim('"', '\'').ToLowerInvariant();
        if (string.IsNullOrEmpty(name)) return null;
        // Labels as browsers read them (the WHATWG Encoding standard): the legacy East Asian and
        // Latin-1 labels mean their Windows supersets.
        name = name switch
        {
            "euc-kr" or "ks_c_5601-1987" or "ks_c_5601-1989" or "ksc5601" or "ksc_5601" or "korean" or "windows-949" or "cp949" => "ks_c_5601-1987",
            "shift_jis" or "shift-jis" or "sjis" or "x-sjis" or "ms_kanji" or "windows-31j" or "csshiftjis" => "shift_jis",
            "gb2312" or "gbk" or "x-gbk" or "chinese" or "csgb2312" => "gbk",
            "iso-8859-1" or "latin1" or "l1" or "us-ascii" or "ascii" or "iso8859-1" or "cp1252" => "windows-1252",
            _ => name,
        };
        try { return name == "utf-8" || name == "utf8" ? new UTF8Encoding(false) : Encoding.GetEncoding(name); }
        catch (ArgumentException) { return null; }
    }

    /// <summary>The end of the page's head in raw bytes (just past "&lt;/head" or at "&lt;body"), or -1.</summary>
    public static int FindHeadEnd(ReadOnlySpan<byte> data)
    {
        for (var i = data.IndexOf((byte)'<'); i >= 0 && i < data.Length; )
        {
            var rest = data[i..];
            if (StartsWithAscii(rest, "</head")) return i + 6;
            if (StartsWithAscii(rest, "<body")) return i;
            var next = rest[1..].IndexOf((byte)'<');
            if (next < 0) return -1;
            i += next + 1;
        }
        return -1;
    }

    private static bool StartsWithAscii(ReadOnlySpan<byte> data, string lower)
    {
        if (data.Length < lower.Length) return false;
        for (var i = 0; i < lower.Length; i++)
        {
            var b = data[i];
            if (b is >= (byte)'A' and <= (byte)'Z') b = (byte)(b | 0x20);
            if (b != lower[i]) return false;
        }
        return true;
    }

    public static PageMeta ParseText(string html, Uri baseUri)
    {
        var metas = new Dictionary<string, string>(StringComparer.Ordinal);
        string? title = null;
        ScanTags(html, (name, attrs) =>
        {
            if (name == "meta" && attrs.TryGetValue("content", out var content))
            {
                var key = attrs.GetValueOrDefault("property") ?? attrs.GetValueOrDefault("name") ?? attrs.GetValueOrDefault("itemprop");
                if (key is not null && content.Trim().Length > 0) metas.TryAdd(key.Trim().ToLowerInvariant(), content);
            }
            return true;
        }, t => title ??= t);

        // The first source that has any text left once cleaned.
        string? First(int max, params string?[] sources)
        {
            foreach (var raw in sources)
                if (Clean(raw, max) is { } text) return text;
            return null;
        }
        string? M(string key) => metas.GetValueOrDefault(key);

        return new PageMeta(
            First(MaxTitle, M("og:title"), M("twitter:title"), title),
            First(MaxDescription, M("og:description"), M("twitter:description"), M("description")),
            First(MaxSiteName, M("og:site_name")),
            ImageUrl(baseUri, metas, "og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src"));
    }

    private static Uri? ImageUrl(Uri baseUri, Dictionary<string, string> metas, params string[] keys)
    {
        foreach (var k in keys)
        {
            if (!metas.TryGetValue(k, out var raw)) continue;
            var value = WebUtility.HtmlDecode(raw).Trim();
            if (value.Length is 0 or > LinkUrl.MaxLength) continue;
            if (Uri.TryCreate(baseUri, value, out var abs) && (abs.Scheme == Uri.UriSchemeHttp || abs.Scheme == Uri.UriSchemeHttps))
                return abs;
        }
        return null;
    }

    /// <summary>Entities decoded, control and bidi characters dropped, whitespace collapsed, cut to length.</summary>
    public static string? Clean(string? raw, int maxLength)
    {
        if (raw is null) return null;
        var text = PlainText.Normalize(WebUtility.HtmlDecode(raw), singleLine: true);
        text = Whitespace().Replace(text, " ").Trim();
        if (text.Length == 0) return null;
        if (text.Length > maxLength)
        {
            var cut = 0;
            var e = StringInfo.GetTextElementEnumerator(text);
            while (e.MoveNext() && e.ElementIndex + ((string)e.Current).Length <= maxLength) cut = e.ElementIndex + ((string)e.Current).Length;
            text = text[..cut].TrimEnd();
        }
        return text.Length == 0 ? null : text;
    }

    /// <summary>
    /// Walks the tags up to the end of the head. <paramref name="onTag"/> gets each start tag's
    /// lower-case name and attributes (first of each name wins) and returns false to stop;
    /// <paramref name="onTitle"/> gets the raw text of each &lt;title&gt;.
    /// </summary>
    private static void ScanTags(string html, Func<string, Dictionary<string, string>, bool> onTag, Action<string> onTitle)
    {
        var i = 0;
        while ((i = html.IndexOf('<', i)) >= 0)
        {
            if (Starts(html, i, "<!--"))
            {
                var end = html.IndexOf("-->", i + 4, StringComparison.Ordinal);
                if (end < 0) return;
                i = end + 3;
                continue;
            }
            if (Starts(html, i, "</"))
            {
                var name = ReadName(html, i + 2, out var after);
                if (name is "head") return;
                var gt = html.IndexOf('>', after);
                if (gt < 0) return;
                i = gt + 1;
                continue;
            }
            if (i + 1 < html.Length && html[i + 1] is '!' or '?')
            {
                var gt = html.IndexOf('>', i + 1);
                if (gt < 0) return;
                i = gt + 1;
                continue;
            }

            var tag = ReadName(html, i + 1, out var pos);
            if (tag.Length == 0) { i++; continue; }
            var attrs = ReadAttributes(html, pos, out var tagEnd);
            if (tagEnd < 0) return; // cut off inside a tag
            i = tagEnd;

            if (tag == "body") return;
            if (!onTag(tag, attrs)) return;
            if (tag is "title" or "script" or "style" or "textarea" or "template")
            {
                var close = html.IndexOf("</" + tag, i, StringComparison.OrdinalIgnoreCase);
                var text = close < 0 ? html[i..] : html[i..close];
                if (tag == "title") onTitle(close < 0 && text.IndexOf('<') is var lt and >= 0 ? text[..lt] : text);
                if (close < 0) return;
                i = close;
            }
        }
    }

    private static bool Starts(string s, int at, string prefix) =>
        string.CompareOrdinal(s, at, prefix, 0, prefix.Length) == 0;

    private static string ReadName(string s, int start, out int end)
    {
        end = start;
        while (end < s.Length && (char.IsAsciiLetterOrDigit(s[end]) || s[end] is '-' or ':' or '_')) end++;
        return s[start..end].ToLowerInvariant();
    }

    private static Dictionary<string, string> ReadAttributes(string s, int i, out int tagEnd)
    {
        var attrs = new Dictionary<string, string>(StringComparer.Ordinal);
        tagEnd = -1;
        while (i < s.Length)
        {
            while (i < s.Length && (char.IsWhiteSpace(s[i]) || s[i] == '/')) i++;
            if (i >= s.Length) return attrs;
            if (s[i] == '>') { tagEnd = i + 1; return attrs; }

            var nameStart = i;
            while (i < s.Length && !char.IsWhiteSpace(s[i]) && s[i] is not ('=' or '>' or '/')) i++;
            var name = s[nameStart..i].ToLowerInvariant();
            while (i < s.Length && char.IsWhiteSpace(s[i])) i++;

            var value = "";
            if (i < s.Length && s[i] == '=')
            {
                i++;
                while (i < s.Length && char.IsWhiteSpace(s[i])) i++;
                if (i >= s.Length) return attrs;
                if (s[i] is '"' or '\'')
                {
                    var q = s[i];
                    var close = s.IndexOf(q, i + 1);
                    if (close < 0) return attrs;
                    value = s[(i + 1)..close];
                    i = close + 1;
                }
                else
                {
                    var start = i;
                    while (i < s.Length && !char.IsWhiteSpace(s[i]) && s[i] != '>') i++;
                    value = s[start..i];
                }
            }
            if (name.Length > 0) attrs.TryAdd(name, value);
        }
        return attrs;
    }

    [GeneratedRegex(@"charset\s*=\s*[""']?([A-Za-z0-9_.:\-]+)", RegexOptions.IgnoreCase)]
    private static partial Regex CharsetParam();

    [GeneratedRegex(@"\s+")]
    private static partial Regex Whitespace();
}
