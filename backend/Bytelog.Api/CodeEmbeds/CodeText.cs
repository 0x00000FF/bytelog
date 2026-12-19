using System.Text;

namespace Bytelog.Api.CodeEmbeds;

/// <summary>What a fetched source file is: text or not, its encoding, lines and highlight language.</summary>
public static class CodeText
{
    public const int MaxBytes = 1024 * 1024;

    static CodeText() => Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);

    /// <summary>
    /// Media types that are text. Git hosts' raw endpoints also answer application/octet-stream
    /// for files they don't recognize, which is only taken from them (<paramref name="fromGitHost"/>)
    /// and then judged by the bytes. Web pages are not source files unless a git host serves them.
    /// </summary>
    public static bool IsTextType(string? mediaType, bool fromGitHost)
    {
        if (mediaType is null) return fromGitHost;
        var t = mediaType.ToLowerInvariant();
        if (t == "text/html" || t == "application/xhtml+xml") return fromGitHost;
        if (t.StartsWith("text/", StringComparison.Ordinal)) return true;
        if (t.EndsWith("+json", StringComparison.Ordinal) || t.EndsWith("+xml", StringComparison.Ordinal)) return true;
        return t switch
        {
            "application/json" or "application/xml" or "application/javascript" or "application/x-javascript"
                or "application/ecmascript" or "application/typescript" or "application/x-typescript"
                or "application/x-sh" or "application/x-shellscript" or "application/yaml" or "application/x-yaml"
                or "application/toml" or "application/sql" or "application/graphql" or "application/x-httpd-php"
                or "application/x-python" or "application/x-ruby" or "application/x-perl" or "application/x-tex"
                or "application/x-ndjson" or "application/csv" => true,
            "application/octet-stream" => fromGitHost,
            _ => false,
        };
    }

    /// <summary>
    /// The file as text, or null when it is binary (NUL bytes outside UTF-16). Byte order marks
    /// decide first, then the charset given, then strict UTF-8, else Windows-1252. CRLF and lone
    /// CR become LF.
    /// </summary>
    public static string? Decode(ReadOnlySpan<byte> bytes, string? charset)
    {
        string text;
        if (bytes.StartsWith((ReadOnlySpan<byte>)[0xFF, 0xFE])) text = Encoding.Unicode.GetString(bytes[2..]);
        else if (bytes.StartsWith((ReadOnlySpan<byte>)[0xFE, 0xFF])) text = Encoding.BigEndianUnicode.GetString(bytes[2..]);
        else
        {
            if (bytes.Contains((byte)0)) return null;
            if (bytes.StartsWith((ReadOnlySpan<byte>)[0xEF, 0xBB, 0xBF])) bytes = bytes[3..];
            text = DecodeWith(bytes, charset);
        }
        if (text.Contains('\0')) return null;
        return text.Replace("\r\n", "\n").Replace('\r', '\n');
    }

    private static string DecodeWith(ReadOnlySpan<byte> bytes, string? charset)
    {
        var name = charset?.Trim().Trim('"', '\'').ToLowerInvariant();
        if (!string.IsNullOrEmpty(name) && name is not ("utf-8" or "utf8" or "us-ascii" or "ascii"))
        {
            try { return Encoding.GetEncoding(name).GetString(bytes); }
            catch (ArgumentException) { }
        }
        try { return new UTF8Encoding(false, throwOnInvalidBytes: true).GetString(bytes); }
        catch (DecoderFallbackException) { return Encoding.GetEncoding(1252).GetString(bytes); }
    }

    /// <summary>Lines in the text; a final line break doesn't start another.</summary>
    public static int CountLines(string text)
    {
        if (text.Length == 0) return 0;
        var n = text.Count(c => c == '\n');
        return text.EndsWith('\n') ? n : n + 1;
    }

    private static readonly Dictionary<string, string> ByExtension = new(StringComparer.Ordinal)
    {
        ["sh"] = "bash", ["bash"] = "bash", ["zsh"] = "bash", ["c"] = "c", ["h"] = "c", ["cc"] = "cpp", ["cpp"] = "cpp",
        ["cxx"] = "cpp", ["hpp"] = "cpp", ["hh"] = "cpp", ["cs"] = "csharp", ["css"] = "css", ["diff"] = "diff",
        ["patch"] = "diff", ["go"] = "go", ["graphql"] = "graphql", ["gql"] = "graphql", ["ini"] = "ini", ["toml"] = "ini",
        ["cfg"] = "ini", ["conf"] = "ini", ["java"] = "java", ["js"] = "javascript", ["mjs"] = "javascript",
        ["cjs"] = "javascript", ["jsx"] = "javascript", ["json"] = "json", ["kt"] = "kotlin", ["kts"] = "kotlin",
        ["less"] = "less", ["lua"] = "lua", ["mk"] = "makefile", ["md"] = "markdown", ["markdown"] = "markdown",
        ["m"] = "objectivec", ["mm"] = "objectivec", ["pl"] = "perl", ["pm"] = "perl", ["php"] = "php", ["py"] = "python",
        ["r"] = "r", ["rb"] = "ruby", ["rs"] = "rust", ["scss"] = "scss", ["sql"] = "sql", ["swift"] = "swift",
        ["ts"] = "typescript", ["tsx"] = "typescript", ["mts"] = "typescript", ["cts"] = "typescript", ["vb"] = "vbnet",
        ["wat"] = "wasm", ["html"] = "xml", ["htm"] = "xml", ["xml"] = "xml", ["svg"] = "xml", ["xhtml"] = "xml",
        ["yml"] = "yaml", ["yaml"] = "yaml",
    };

    /// <summary>The highlight.js language for a file name: the same as languageOfFile in the frontend's doc/highlight.ts.</summary>
    public static string LanguageOf(string path)
    {
        var lower = path.ToLowerInvariant();
        var name = lower[(lower.LastIndexOf('/') + 1)..];
        if (name is "makefile" or "gnumakefile") return "makefile";
        if (name == "dockerfile") return "bash";
        var ext = name.Contains('.') ? name[(name.LastIndexOf('.') + 1)..] : "";
        return ByExtension.GetValueOrDefault(ext, "plaintext");
    }
}
