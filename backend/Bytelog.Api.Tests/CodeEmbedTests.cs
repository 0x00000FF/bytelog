using System.Text;
using Bytelog.Api.CodeEmbeds;

namespace Bytelog.Api.Tests;

public class CodeEmbedTests
{
    private static CodeLocation Parse(string url)
    {
        Assert.True(CodeUrl.TryParse(url, anyPort: false, out var loc, out var error), error);
        return loc;
    }

    // ---- URLs --------------------------------------------------------------------------------

    [Fact]
    public void GitHub_blob_with_a_range()
    {
        var l = Parse("https://github.com/dotnet/runtime/blob/main/src/libraries/System.Text.Json/README.md#L10-L25");
        Assert.Equal((CodeProviders.GitHub, "github.com", "dotnet/runtime"), (l.Provider, l.Host, l.Repo));
        Assert.Equal(["main", "src", "libraries", "System.Text.Json", "README.md"], l.RefAndPath);
        Assert.Equal(new LineSpec(10, 25), l.Lines);
    }

    [Theory]
    [InlineData("https://github.com/o/r/blob/main/a.cs#L7", 7, null)]
    [InlineData("https://github.com/o/r/blob/main/a.cs", null, null)]
    [InlineData("https://github.com/o/r/blob/main/a.cs#readme", null, null)]
    [InlineData("https://github.com/o/r/blob/main/a.cs#L3C5-L9C2", 3, 9)]
    [InlineData("https://gitlab.com/g/p/-/blob/main/a.cs#L10-25", 10, 25)]
    [InlineData("https://codeberg.org/o/r/src/branch/main/a.cs#L4-L6", 4, 6)]
    public void Fragments(string url, int? start, int? end)
    {
        var l = Parse(url);
        Assert.Equal(start is null ? null : new LineSpec(start.Value, end), l.Lines);
    }

    [Fact]
    public void GitHub_branch_with_slashes_is_split_by_the_refs_the_host_knows()
    {
        var l = Parse("https://github.com/o/r/blob/feature/deep/name/src/app.ts");
        Assert.Equal(["feature", "deep", "name", "src", "app.ts"], l.RefAndPath);
        var split = CodeUrl.SplitByRefs(l.RefAndPath, ["feature", "feature/deep", "feature/deep/name", "feature-x", "feature/deep/name/src/app.ts"]);
        Assert.Equal("feature/deep/name", split!.Value.Ref);
        Assert.Equal(["src", "app.ts"], split.Value.Path);
        Assert.Null(CodeUrl.SplitByRefs(l.RefAndPath, ["main", "featur"]));
    }

    [Fact]
    public void Splits_go_shortest_ref_first_and_always_leave_a_path()
    {
        var splits = CodeUrl.Splits(["release", "1.0", "src", "a.c"]).Select(s => (s.Ref, string.Join('/', s.Path))).ToArray();
        Assert.Equal([("release", "1.0/src/a.c"), ("release/1.0", "src/a.c"), ("release/1.0/src", "a.c")], splits);
        Assert.Single(CodeUrl.Splits(["abc1234", "x", "y"], max: 1));
    }

    [Theory]
    [InlineData("https://raw.githubusercontent.com/o/r/main/src/a.py", new[] { "main", "src", "a.py" })]
    [InlineData("https://raw.githubusercontent.com/o/r/refs/heads/feat/x/a.py", new[] { "feat", "x", "a.py" })]
    [InlineData("https://raw.githubusercontent.com/o/r/0123456789abcdef0123456789abcdef01234567/a.py", new[] { "0123456789abcdef0123456789abcdef01234567", "a.py" })]
    public void Raw_githubusercontent(string url, string[] refAndPath)
    {
        var l = Parse(url);
        Assert.Equal((CodeProviders.GitHub, "github.com", "o/r"), (l.Provider, l.Host, l.Repo));
        Assert.Equal(refAndPath, l.RefAndPath);
    }

    [Theory]
    [InlineData("https://gitlab.com/group/sub/project/-/blob/main/lib/x.rb", "gitlab.com", "group/sub/project")]
    [InlineData("https://git.example.org/team/app/-/blob/v1.2/x.rb", "git.example.org", "team/app")]
    [InlineData("https://gitlab.com/group/project/-/raw/main/x.rb", "gitlab.com", "group/project")]
    public void GitLab_on_any_host(string url, string host, string repo)
    {
        var l = Parse(url);
        Assert.Equal((CodeProviders.GitLab, host, repo), (l.Provider, l.Host, l.Repo));
        Assert.Equal("x.rb", l.RefAndPath[^1]);
        Assert.Equal($"https://{host}", l.Origin);
    }

    [Theory]
    [InlineData("https://codeberg.org/forgejo/forgejo/src/branch/forgejo/README.md", "branch", new[] { "forgejo", "README.md" })]
    [InlineData("https://codeberg.org/o/r/src/commit/abc1234/dir/a.go", "commit", new[] { "abc1234", "dir", "a.go" })]
    [InlineData("https://gitea.example.com/o/r/src/tag/v1.0/a.go", "tag", new[] { "v1.0", "a.go" })]
    [InlineData("https://gitea.example.com/o/r/src/branch/fix/bug/a.go", "branch", new[] { "fix", "bug", "a.go" })]
    [InlineData("https://gitea.example.com/o/r/raw/branch/main/a.go", "branch", new[] { "main", "a.go" })]
    public void Gitea_and_forgejo(string url, string kind, string[] refAndPath)
    {
        var l = Parse(url);
        Assert.Equal(CodeProviders.Gitea, l.Provider);
        Assert.Equal(new Uri(url).Segments[1].TrimEnd('/') + "/" + new Uri(url).Segments[2].TrimEnd('/'), l.Repo);
        Assert.Equal(kind, l.Kind);
        Assert.Equal(refAndPath, l.RefAndPath);
    }

    [Fact]
    public void Other_https_files()
    {
        var l = Parse("https://example.com/files/script.sh?x=1#L2");
        Assert.Equal((CodeProviders.Other, "example.com", ""), (l.Provider, l.Host, l.Repo));
        Assert.Equal("https://example.com/files/script.sh?x=1", l.Url.AbsoluteUri);
        Assert.Equal(new LineSpec(2, null), l.Lines);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("not a url")]
    [InlineData("http://github.com/o/r/blob/main/a.cs")]          // not https
    [InlineData("http://example.com/a.txt")]
    [InlineData("ftp://example.com/a.txt")]
    [InlineData("https://user:pw@github.com/o/r/blob/main/a.cs")]
    [InlineData("https://github.com/o/r")]                          // a repository, not a file
    [InlineData("https://github.com/o/r/tree/main/src")]
    [InlineData("https://github.com/o/r/blob/main")]                // ref without a path
    [InlineData("https://raw.githubusercontent.com/o/r/main")]
    [InlineData("https://example.com/")]
    public void Rejected_shapes(string? url)
    {
        Assert.False(CodeUrl.TryParse(url, anyPort: false, out _, out var error));
        Assert.Equal("code.url", error);
    }

    [Fact]
    public void Escaped_slashes_survive_the_fetchers_normalizing()
    {
        const string api = "https://gitlab.com/api/v4/projects/g%2Fsub%2Fp/repository/files/lib%2Fa%20b.rb/raw?ref=abc";
        Assert.True(Bytelog.Api.LinkPreviews.LinkUrl.TryNormalize(new Uri(api), false, out var normal, out _));
        Assert.Equal(api, normal.AbsoluteUri);
    }

    [Fact]
    public void Other_ports_are_blocked()
    {
        Assert.False(CodeUrl.TryParse("https://git.example.com:8443/o/r/src/branch/main/a.go", false, out _, out var error));
        Assert.Equal("link.blocked", error);
        Assert.True(CodeUrl.TryParse("https://git.example.com:8443/o/r/src/branch/main/a.go", true, out var l, out _));
        Assert.Equal("https://git.example.com:8443", l.Origin);
    }

    [Theory]
    [InlineData("abc1234", true)]
    [InlineData("0123456789abcdef0123456789abcdef01234567", true)]
    [InlineData("abc123", false)]
    [InlineData("main", false)]
    [InlineData("abcdefg", false)]
    public void Sha_shapes(string s, bool looksLikeSha) => Assert.Equal(looksLikeSha, CodeUrl.LooksLikeSha(s));

    // ---- lines -------------------------------------------------------------------------------

    [Theory]
    [InlineData("L1", 1, null)]
    [InlineData("L10-L25", 10, 25)]
    [InlineData("L10-25", 10, 25)]
    public void Line_fragments(string fragment, int start, int? end)
    {
        Assert.True(CodeUrl.TryParseLines(fragment, out var l));
        Assert.Equal(new LineSpec(start, end), l);
    }

    [Theory]
    [InlineData("L0")]
    [InlineData("L-1")]
    [InlineData("10-20")]
    [InlineData("L99999999999")]
    [InlineData("L1-L0")]
    [InlineData("l5")]
    public void Bad_line_fragments(string fragment) => Assert.False(CodeUrl.TryParseLines(fragment, out _));

    [Fact]
    public void Ranges_are_checked_against_the_file()
    {
        Assert.Equal((10, 25), CodeUrl.Clamp(new LineSpec(10, 25), 100));
        Assert.Equal((10, 40), CodeUrl.Clamp(new LineSpec(10, 999), 40));  // end clamped
        Assert.Equal((5, 5), CodeUrl.Clamp(new LineSpec(5, null), 40));
        Assert.Equal((3, 8), CodeUrl.Clamp(new LineSpec(8, 3), 40));       // reversed
        Assert.Null(CodeUrl.Clamp(new LineSpec(41, 50), 40));                // starts past the end
        Assert.Null(CodeUrl.Clamp(null, 40));
        Assert.Null(CodeUrl.Clamp(new LineSpec(1, 1), 0));
    }

    [Fact]
    public void Fragments_in_each_hosts_style()
    {
        Assert.Equal("#L10-L25", CodeUrl.Fragment(CodeProviders.GitHub, (10, 25)));
        Assert.Equal("#L10-25", CodeUrl.Fragment(CodeProviders.GitLab, (10, 25)));
        Assert.Equal("#L10-L25", CodeUrl.Fragment(CodeProviders.Gitea, (10, 25)));
        Assert.Equal("#L7", CodeUrl.Fragment(CodeProviders.GitHub, (7, 7)));
        Assert.Equal("", CodeUrl.Fragment(CodeProviders.GitHub, null));
    }

    [Theory]
    [InlineData("", 0)]
    [InlineData("a", 1)]
    [InlineData("a\n", 1)]
    [InlineData("a\nb", 2)]
    [InlineData("a\nb\n\n", 3)]
    public void Line_counts(string text, int lines) => Assert.Equal(lines, CodeText.CountLines(text));

    // ---- language ----------------------------------------------------------------------------

    [Theory]
    [InlineData("src/Program.cs", "csharp")]
    [InlineData("a/b/App.TSX", "typescript")]
    [InlineData("Makefile", "makefile")]
    [InlineData("build/GNUmakefile", "makefile")]
    [InlineData("docker/Dockerfile", "bash")]
    [InlineData("config.toml", "ini")]
    [InlineData("index.html", "xml")]
    [InlineData("x.yml", "yaml")]
    [InlineData("lib.rs", "rust")]
    [InlineData("README", "plaintext")]
    [InlineData("archive.tar.gz", "plaintext")]
    [InlineData("weird.", "plaintext")]
    [InlineData("a.b/c", "plaintext")]
    public void Language_from_the_file_name(string path, string language) => Assert.Equal(language, CodeText.LanguageOf(path));

    // ---- text or binary ----------------------------------------------------------------------

    [Theory]
    [InlineData("text/plain", false, true)]
    [InlineData("text/x-csharp", false, true)]
    [InlineData("application/json", false, true)]
    [InlineData("application/ld+json", false, true)]
    [InlineData("application/javascript", false, true)]
    [InlineData("application/octet-stream", true, true)]
    [InlineData("application/octet-stream", false, false)]
    [InlineData("text/html", false, false)]
    [InlineData("text/html", true, true)]
    [InlineData("image/png", true, false)]
    [InlineData("application/pdf", true, false)]
    [InlineData(null, true, true)]
    [InlineData(null, false, false)]
    public void Text_types(string? type, bool fromGitHost, bool text) => Assert.Equal(text, CodeText.IsTextType(type, fromGitHost));

    [Fact]
    public void Decodes_utf8_and_strips_the_bom_and_crlf()
    {
        var bytes = new byte[] { 0xEF, 0xBB, 0xBF }.Concat(Encoding.UTF8.GetBytes("한글\r\nline2\rline3\n")).ToArray();
        Assert.Equal("한글\nline2\nline3\n", CodeText.Decode(bytes, null));
    }

    [Fact]
    public void Nul_bytes_mean_binary()
    {
        Assert.Null(CodeText.Decode([0x89, 0x50, 0x4E, 0x47, 0x00, 0x01], null));
        Assert.Null(CodeText.Decode(Encoding.UTF8.GetBytes("text\0more"), "utf-8"));
    }

    [Fact]
    public void Utf16_with_a_bom_is_text()
    {
        var bytes = new byte[] { 0xFF, 0xFE }.Concat(Encoding.Unicode.GetBytes("hi\r\n")).ToArray();
        Assert.Equal("hi\n", CodeText.Decode(bytes, null));
    }

    [Fact]
    public void Invalid_utf8_falls_back_to_windows_1252_and_a_given_charset_is_used()
    {
        Assert.Equal("café", CodeText.Decode([0x63, 0x61, 0x66, 0xE9], null));
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
        Assert.Equal("한글", CodeText.Decode(Encoding.GetEncoding(949).GetBytes("한글"), "euc-kr"));
    }
}
