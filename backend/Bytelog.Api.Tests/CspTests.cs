using System.Text;
using Bytelog.Api.Csp;

namespace Bytelog.Api.Tests;

public class CspSourceTests
{
    [Theory]
    [InlineData("https://www.youtube.com", "https://www.youtube.com")]
    [InlineData("  https://WWW.YouTube.COM/  ", "https://www.youtube.com")]
    [InlineData("HTTPS://player.vimeo.com/video/", "https://player.vimeo.com/video/")]
    [InlineData("https://*.example.com", "https://*.example.com")]
    [InlineData("https://cdn.example.com:443", "https://cdn.example.com")]
    [InlineData("https://cdn.example.com:8443/assets", "https://cdn.example.com:8443/assets")]
    [InlineData("http://localhost:5173", "http://localhost:5173")]
    [InlineData("http://127.0.0.1", "http://127.0.0.1")]
    [InlineData("https://203.0.113.7", "https://203.0.113.7")]
    [InlineData("https://bücher.example", "https://xn--bcher-kva.example")]
    [InlineData("https://例え.jp", "https://xn--r8jz45g.jp")]
    [InlineData("https://example.com/a%20b", "https://example.com/a%20b")]
    public void Accepts_and_normalizes_origins(string input, string expected)
    {
        var (value, error) = CspRules.Normalize(input);
        Assert.Null(error);
        Assert.Equal(expected, value);
    }

    [Theory]
    // breaking out of the source list, the directive or the header
    [InlineData("https://a.com; script-src 'unsafe-inline'")]
    [InlineData("https://a.com;")]
    [InlineData("https://a.com,https://b.com")]
    [InlineData("https://a.com 'unsafe-inline'")]
    [InlineData("https://a.com\r\nSet-Cookie: x=1")]
    [InlineData("https://a.com\u0000")]
    [InlineData("https://a.com\tb")]
    [InlineData("https://a.com/\"")]
    [InlineData("https://a.com/'")]
    [InlineData("https://a.com/<x>")]
    [InlineData("https://a.com/\\")]
    // keywords, nonces, hashes
    [InlineData("'unsafe-inline'")]
    [InlineData("'unsafe-eval'")]
    [InlineData("'none'")]
    [InlineData("'self'")]
    [InlineData("'strict-dynamic'")]
    [InlineData("'nonce-abc'")]
    [InlineData("'sha256-abc='")]
    [InlineData("unsafe-inline")]
    // wildcards and bare schemes
    [InlineData("*")]
    [InlineData("https://*")]
    [InlineData("https://*.com")]
    [InlineData("https://a.*.com")]
    [InlineData("https://*.*.com")]
    [InlineData("https://example.com:*")]
    [InlineData("https://example.com/*")]
    [InlineData("https:")]
    [InlineData("http:")]
    [InlineData("data:")]
    [InlineData("blob:")]
    [InlineData("https://")]
    [InlineData("javascript:alert(1)")]
    [InlineData("javascript://example.com/%0aalert(1)")]
    [InlineData("data:text/html,<script>")]
    [InlineData("ws://example.com")]
    [InlineData("wss://example.com")]
    [InlineData("ftp://example.com")]
    // hosts that are not names
    [InlineData("example.com")]
    [InlineData("//example.com")]
    [InlineData("https://localhost.")]
    [InlineData("https://intranet")]
    [InlineData("https://-a.com")]
    [InlineData("https://a_b.com")]
    [InlineData("https://user:pw@example.com")]
    [InlineData("https://[::1]")]
    [InlineData("https://256.1.1.1")]
    [InlineData("https://1.2.3")]
    [InlineData("https://*.1.2.3.4")]
    [InlineData("https://example.com:0")]
    [InlineData("https://example.com:65536")]
    [InlineData("https://example.com?x=1")]
    [InlineData("https://example.com/#x")]
    [InlineData("https://example.com//x")]
    [InlineData("https://example.com/😀")]
    [InlineData("https://exa mple.com")]
    [InlineData("")]
    public void Rejects_anything_but_an_origin(string input)
    {
        var (value, error) = CspRules.Normalize(input);
        Assert.Null(value);
        Assert.NotNull(error);
        Assert.True(error!.StartsWith("csp.source_", StringComparison.Ordinal), error);
    }

    [Theory]
    [InlineData("http://example.com")]
    [InlineData("http://*.example.com")]
    [InlineData("http://203.0.113.7")]
    public void Plain_http_only_for_loopback(string input) =>
        Assert.StartsWith("csp.source_insecure|", CspRules.Normalize(input).Error);

    [Fact]
    public void Too_long_entries_are_refused()
    {
        var input = "https://" + new string('a', 60) + "." + new string('b', 60) + "." + new string('c', 60) + ".example.com";
        Assert.Equal($"csp.source_too_long|{CspRules.MaxLength}", CspRules.Normalize(input).Error);
    }

    [Fact]
    public void Error_codes_quote_the_value_safely()
    {
        var (_, error) = CspRules.Normalize("https://a.com|b;c");
        Assert.Equal("csp.source_invalid|https://a.com?b;c", error);
        Assert.Equal(2, error!.Split('|').Length);
    }

    [Fact]
    public void Validate_dedupes_limits_and_keys_errors_by_directive()
    {
        var (sources, errors) = CspRules.Validate(new Dictionary<string, string[]?>
        {
            ["frame-src"] = ["https://www.youtube.com", "https://WWW.youtube.com/", " ", "https://player.vimeo.com"],
            ["img-src"] = null,
        });
        Assert.Empty(errors);
        Assert.Equal(["https://www.youtube.com", "https://player.vimeo.com"], sources["frame-src"]);
        Assert.Empty(sources["img-src"]);
        Assert.Equal(CspRules.Directives, sources.Keys);

        var many = Enumerable.Range(1, CspRules.MaxPerDirective + 1).Select(i => $"https://s{i}.example.com").ToArray();
        (_, errors) = CspRules.Validate(new Dictionary<string, string[]?>
        {
            ["img-src"] = many,
            ["script-src"] = ["'unsafe-inline'"],
            ["object-src"] = ["https://a.com"],
        });
        Assert.Equal([$"csp.too_many|{CspRules.MaxPerDirective}"], errors["img-src"]);
        Assert.Equal(["csp.source_invalid|'unsafe-inline'"], errors["script-src"]);
        Assert.Equal(["csp.directive|object-src"], errors["sources"]);
    }

    [Theory]
    [InlineData("script-src-elem", "script-src")]
    [InlineData("style-src-attr", "style-src")]
    [InlineData("child-src", "frame-src")]
    [InlineData("img-src", "img-src")]
    [InlineData("worker-src", null)]
    [InlineData("frame-ancestors", null)]
    [InlineData("base-uri", null)]
    public void Reported_directives_map_to_editable_ones(string reported, string? target) =>
        Assert.Equal(target, CspRules.TargetOf(reported));
}

public class CspPolicyTests
{
    private static readonly Dictionary<string, string[]> None = CspRules.Directives.ToDictionary(d => d, _ => Array.Empty<string>());

    private static Dictionary<string, string> Directives(string policy) =>
        policy.Split("; ").ToDictionary(d => d.Split(' ')[0], d => d);

    [Fact]
    public void Production_policy_is_strict()
    {
        var p = CspPolicy.Build(None, "abc123==", dev: false, https: true);
        var d = Directives(p);
        Assert.Equal("default-src 'self'", d["default-src"]);
        Assert.Equal("script-src 'self' 'nonce-abc123==' 'strict-dynamic'", d["script-src"]);
        Assert.Equal("style-src 'self' 'unsafe-inline'", d["style-src"]);
        Assert.Equal("img-src 'self' data: blob:", d["img-src"]);
        Assert.Equal("font-src 'self' data:", d["font-src"]);
        Assert.Equal("connect-src 'self'", d["connect-src"]);
        Assert.Equal("media-src 'self' blob:", d["media-src"]);
        Assert.Equal("frame-src 'none'", d["frame-src"]);
        Assert.Equal("worker-src 'self' blob:", d["worker-src"]);
        Assert.Equal("object-src 'none'", d["object-src"]);
        Assert.Equal("base-uri 'self'", d["base-uri"]);
        Assert.Equal("form-action 'self'", d["form-action"]);
        Assert.Equal("frame-ancestors 'none'", d["frame-ancestors"]);
        Assert.True(d.ContainsKey("upgrade-insecure-requests"));
        Assert.Equal("report-uri /api/csp-report", d["report-uri"]);
        Assert.Equal("report-to csp", d["report-to"]);
        Assert.DoesNotContain("unsafe-eval", p);
        Assert.DoesNotContain("ws:", p);
        Assert.DoesNotContain("'unsafe-inline'", d["script-src"]);
    }

    [Fact]
    public void Development_adds_eval_and_websockets_and_http_skips_the_upgrade()
    {
        var d = Directives(CspPolicy.Build(None, "n", dev: true, https: false));
        Assert.Equal("script-src 'self' 'nonce-n' 'strict-dynamic' 'unsafe-eval'", d["script-src"]);
        Assert.Equal("connect-src 'self' ws: wss:", d["connect-src"]);
        Assert.False(d.ContainsKey("upgrade-insecure-requests"));
        // Chrome ignores Reporting-Endpoints on http pages, and report-uri whenever report-to is there.
        Assert.Equal("report-uri /api/csp-report", d["report-uri"]);
        Assert.False(d.ContainsKey("report-to"));
        Assert.Equal(["Content-Security-Policy", "X-Frame-Options"], CspPolicy.Headers(CspRules.Enforce, None, "n", dev: true, https: false).Select(h => h.Name));
    }

    [Fact]
    public void Only_the_admins_sources_are_added_per_directive()
    {
        var admin = new Dictionary<string, string[]>
        {
            ["img-src"] = ["https://images.example.com"],
            ["frame-src"] = ["https://www.youtube-nocookie.com", "https://player.vimeo.com"],
            ["script-src"] = ["https://platform.twitter.com"],
        };
        var d = Directives(CspPolicy.Build(admin, "n", dev: false, https: true));
        Assert.Equal("img-src 'self' data: blob: https://images.example.com", d["img-src"]);
        Assert.Equal("frame-src https://www.youtube-nocookie.com https://player.vimeo.com", d["frame-src"]);
        Assert.Equal("script-src 'self' 'nonce-n' 'strict-dynamic' https://platform.twitter.com", d["script-src"]);
        // Nothing appears that the admin didn't add (no provider hosts slipped in).
        var none = Directives(CspPolicy.Build(new Dictionary<string, string[]>(), "n", dev: false, https: true));
        Assert.Equal("img-src 'self' data: blob:", none["img-src"]);
    }

    [Fact]
    public void Report_only_mode_switches_the_header_and_keeps_framing_blocked()
    {
        var enforce = CspPolicy.Headers(CspRules.Enforce, None, "n", dev: false, https: true);
        Assert.Equal(["Content-Security-Policy", "X-Frame-Options", "Reporting-Endpoints"], enforce.Select(h => h.Name));
        Assert.Equal("DENY", enforce[1].Value);
        Assert.Equal("csp=\"/api/csp-report\"", enforce[2].Value);

        var report = CspPolicy.Headers(CspRules.ReportOnly, None, "n", dev: false, https: true);
        // No enforced Content-Security-Policy at all: Next.js would read the nonce from it.
        Assert.Equal(["Content-Security-Policy-Report-Only", "X-Frame-Options", "Reporting-Endpoints"], report.Select(h => h.Name));
        Assert.Contains("'nonce-n'", report[0].Value);
        Assert.DoesNotContain("frame-ancestors", report[0].Value); // ignored in report-only policies
        Assert.DoesNotContain("upgrade-insecure-requests", report[0].Value);
        Assert.Equal("DENY", report[1].Value);
    }
}

public class CspReportParserTests
{
    private static IReadOnlyList<CspViolation> Parse(string json) => CspReportParser.Parse(Encoding.UTF8.GetBytes(json));

    [Fact]
    public void Reads_report_uri_reports()
    {
        var v = Parse("""
            {"csp-report":{"document-uri":"https://blog.example/e/AbC?secret=1#frag","referrer":"",
             "violated-directive":"img-src","effective-directive":"img-src","original-policy":"…",
             "blocked-uri":"https://tracker.example.net:8443/pixel.gif?uid=42","source-file":"https://blog.example/_next/static/chunk.js?v=1",
             "line-number":1,"status-code":200}}
            """);
        var r = Assert.Single(v);
        Assert.Equal(new CspViolation("img-src", "https://tracker.example.net:8443", "/e/AbC", "https://blog.example"), r);
    }

    [Fact]
    public void Keeps_only_reports_about_the_sites_own_pages_when_its_host_is_known()
    {
        static string Report(string page) =>
            "{\"csp-report\":{\"document-uri\":\"" + page + "\",\"effective-directive\":\"img-src\",\"blocked-uri\":\"https://tracker.example.net/p.gif\"}}";
        static int Count(string page) => CspReportParser.Parse(Encoding.UTF8.GetBytes(Report(page)), "blog.example").Count;
        Assert.Equal(1, Count("https://blog.example/e/abc"));
        Assert.Equal(1, Count("https://BLOG.example:8443/"));
        Assert.Equal(0, Count("https://evil.example/e/abc"));
        Assert.Equal(0, Count("https://blog.example.evil.example/"));
        Assert.Equal(0, Count("not a url"));
    }

    [Fact]
    public void Reads_reporting_api_batches()
    {
        var v = Parse("""
            [{"age":10,"type":"csp-violation","url":"https://blog.example/","user_agent":"UA",
              "body":{"blockedURL":"inline","documentURL":"https://blog.example/login?next=/x","effectiveDirective":"script-src-elem",
                      "disposition":"enforce","sample":"alert(1)","sourceFile":"https://blog.example/login","lineNumber":3}},
             {"type":"deprecation","body":{"id":"x"}},
             {"type":"csp-violation","body":{"blockedURL":"eval","documentURL":"https://blog.example/","effectiveDirective":"script-src"}},
             {"type":"csp-violation","body":{"blockedURL":"https://WWW.YouTube.com/embed/x?t=1","documentURL":"https://blog.example/e/1","effectiveDirective":"frame-src"}}]
            """);
        Assert.Equal(
            [
                new CspViolation("script-src-elem", "inline", "/login", "https://blog.example"),
                new CspViolation("script-src", "eval", "/", null),
                new CspViolation("frame-src", "https://www.youtube.com", "/e/1", null),
            ], v);
    }

    [Fact]
    public void Falls_back_to_the_violated_directive()
    {
        var r = Assert.Single(Parse("""{"csp-report":{"violated-directive":"font-src 'self' data:","blocked-uri":"https://fonts.gstatic.com/s/x.woff2"}}"""));
        Assert.Equal("font-src", r.Directive);
        Assert.Equal("https://fonts.gstatic.com", r.Blocked);
        Assert.Null(r.DocumentPath);
    }

    [Theory]
    [InlineData("""{"csp-report":{"effective-directive":"script-src","blocked-uri":"chrome-extension://abcdef/inject.js","document-uri":"https://blog.example/"}}""")]
    [InlineData("""{"csp-report":{"effective-directive":"script-src","blocked-uri":"inline","source-file":"moz-extension://1234/content.js","document-uri":"https://blog.example/"}}""")]
    [InlineData("""{"csp-report":{"effective-directive":"style-src","blocked-uri":"inline","document-uri":"safari-web-extension://x/page.html"}}""")]
    [InlineData("""{"csp-report":{"effective-directive":"img-src","blocked-uri":"data","document-uri":"https://blog.example/"}}""")]
    [InlineData("""{"csp-report":{"effective-directive":"img-src","blocked-uri":"data:image/png;base64,xx","document-uri":"https://blog.example/"}}""")]
    [InlineData("""{"csp-report":{"effective-directive":"frame-src","blocked-uri":"about:blank","document-uri":"https://blog.example/"}}""")]
    [InlineData("""{"csp-report":{"effective-directive":"script-src","blocked-uri":"javascript:alert(1)"}}""")]
    [InlineData("""{"csp-report":{"effective-directive":"script-src","blocked-uri":"trusted-types-sink"}}""")]
    [InlineData("""{"csp-report":{"effective-directive":"img-src","blocked-uri":""}}""")]
    [InlineData("""{"csp-report":{"effective-directive":"IMG SRC; x","blocked-uri":"https://a.example"}}""")]
    [InlineData("""{"csp-report":{"blocked-uri":"https://a.example"}}""")]
    [InlineData("""{"csp-report":"nope"}""")]
    [InlineData("""[{"type":"csp-violation","body":[1,2]}]""")]
    [InlineData("""{"type":"network-error","body":{"blockedURL":"https://a.example","effectiveDirective":"img-src"}}""")]
    [InlineData("""not json at all""")]
    [InlineData("""{"csp-report":""")]
    [InlineData("")]
    [InlineData("42")]
    public void Ignores_noise_and_garbage(string body) => Assert.Empty(Parse(body));

    [Fact]
    public void Oversized_or_deeply_nested_bodies_are_ignored()
    {
        var big = "{\"csp-report\":{\"effective-directive\":\"img-src\",\"blocked-uri\":\"https://a.example\",\"x\":\"" + new string('a', CspReportParser.MaxBytes) + "\"}}";
        Assert.Empty(Parse(big));
        Assert.Empty(Parse(new string('[', 100) + new string(']', 100)));
    }

    [Fact]
    public void Takes_at_most_a_batch_per_request()
    {
        var one = """{"type":"csp-violation","body":{"blockedURL":"https://a.example","effectiveDirective":"img-src"}}""";
        Assert.Equal(CspReportParser.MaxPerRequest, Parse("[" + string.Join(",", Enumerable.Repeat(one, 50)) + "]").Count);
    }

    [Theory]
    [InlineData("application/csp-report", true)]
    [InlineData("application/reports+json; charset=utf-8", true)]
    [InlineData("application/json", true)]
    [InlineData("text/plain", false)]
    [InlineData("multipart/form-data; boundary=x", false)]
    [InlineData(null, false)]
    public void Content_types(string? ct, bool ok) => Assert.Equal(ok, CspReportParser.IsReportContentType(ct));
}
