using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Bytelog.Api.Docs;
using Bytelog.Api.Entries;
using Bytelog.Api.Translation;

namespace Bytelog.Api.Tests;

/// <summary>Documents built from JSON text, the way clients send them.</summary>
internal static class D
{
    public const string Sha = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
    public const string FileId = "01938a2e-1111-7000-8000-000000000001";

    public static string File(string id = FileId, string extra = "") =>
        $$$"""{"id":"{{{id}}}","name":"a.zip","type":"application/zip","size":4,"sha256":"{{{Sha}}}"{{{extra}}}}""";

    public static string P(string id, string text) => $$$"""{"id":"{{{id}}}","type":"paragraph","text":[{"t":"{{{text}}}"}]}""";

    public static string Row(string id, params string[] blocks) => $$$"""{"id":"{{{id}}}","blocks":[{{{string.Join(",", blocks)}}}]}""";

    public static string Doc(string rows, string refs = "") => $$$"""{"v":1,"rows":[{{{rows}}}],"refs":[{{{refs}}}]}""";

    public static string One(string block) => Doc(Row("r1", block));

    /// <summary>Every block type, side by side rows, citations, a spanning image.</summary>
    public static string Full() => Doc(string.Join(",",
        Row("r1", """{"id":"h","type":"heading","level":2,"text":[{"t":"제목 "},{"t":"굵게","b":true}]}"""),
        Row("r2",
            """{"id":"p1","type":"paragraph","text":[{"t":"Hello "},{"t":"link","href":"https://example.com/a","i":true},{"ref":"x1"},{"br":true},{"t":"next "},{"t":"npm i","code":true}]}""",
            """{"id":"q","type":"quote","text":[{"t":"Quoted"}]}"""),
        Row("r3", """{"id":"l","type":"list","ordered":true,"items":[[{"t":"one"}],[{"t":"two"},{"ref":"x2"}]]}"""),
        Row("r4", """{"id":"d","type":"divider"}"""),
        Row("r5", """{"id":"t","type":"table","headerRows":1,"cells":[[{"text":[{"t":"Item"}]},{"text":[{"t":"Price"}],"align":"right"}],[{"text":[{"t":"Tea"}]},{"text":[{"t":"3"}],"format":{"kind":"currency","currency":"KRW"}}],[{"text":[{"t":"Sum"}],"bg":"yellow"},{"text":[],"formula":"=SUM(B2:B2)","borders":{"top":{"style":"double","width":2,"color":"#AABBCC"}}}]],"caption":[{"t":"Prices"}],"style":{"striped":true,"frame":{"style":"solid","width":1}}}"""),
        Row("r6", $$$"""{"id":"img","type":"image","file":{{{File("01938a2e-1111-7000-8000-000000000002")}}},"alt":"A cat","caption":[{"t":"The cat"}],"width":800,"height":600,"exif":{"make":"Canon","fNumber":2.8,"exposureTime":0.004,"iso":200,"takenAt":"2024-05-01T12:30:00","gps":"37,127"}}""",
            P("beside1", "Beside one")) + ",\n" + """{"id":"r6b","blocks":[""" + P("beside2", "Beside two") + "]}",
        Row("r7", """{"id":"v","type":"video","source":{"embed":{"provider":"youtube","id":"dQw4w9WgXcQ"}},"caption":[{"t":"Clip"}]}"""),
        Row("r8", """{"id":"c","type":"code","language":"csharp","code":"var x = 1;\r\n","filename":"a.cs","caption":[{"t":"Code"}]}"""),
        Row("r9", $$$"""{"id":"f","type":"file","file":{{{File()}}},"archive":{"format":"zip","entries":[{"path":"src","size":0,"dir":true},{"path":"src/a.txt","size":4}],"totalEntries":2,"totalSize":4}}"""),
        Row("r10", """{"id":"m","type":"math","tex":"e^{i\\pi}+1=0","numbered":true}"""),
        Row("r11", """{"id":"lk","type":"link","url":"https://example.org/post","title":"A post","description":"About it","siteName":"Example","image":{"id":"01938a2e-1111-7000-8000-000000000009","width":1200,"height":630},"fetchedAt":"2026-12-01T10:00:00Z"}""")),
        """{"id":"x1","title":"First source","url":"https://example.net/1","note":"p. 3"},{"id":"x2","title":"Second"},{"id":"x3","url":"https://example.net/3"}""")
        .Replace("\"blocks\":[" + "{\"id\":\"img\"", "\"spans\":[2,1],\"blocks\":[{\"id\":\"img\"");
}

public class DocRulesTests
{
    private static ValidDoc Ok(string json)
    {
        Assert.True(DocRules.TryValidate(json, out var doc, out var error), error);
        return doc;
    }

    private static string Error(string json)
    {
        Assert.False(DocRules.TryValidate(json, out _, out var error));
        return error;
    }

    [Fact]
    public void A_document_with_every_block_type_is_valid_and_normalized()
    {
        var d = Ok(D.Full());
        Assert.Equal(14, d.BlockCount);
        Assert.Equal("text", d.Shape);
        // Unknown fields are dropped (GPS above all), CRLF folded, colours lower-cased.
        Assert.DoesNotContain("gps", d.Json);
        Assert.Contains("\"code\":\"var x = 1;\"", d.Json);
        Assert.Contains("#aabbcc", d.Json);
        // One row per line, so revision line diffs stay small.
        Assert.Equal(12 + 1 + 3 + 1, d.Json.Count(c => c == '\n'));
        Assert.Equal(2, d.Files.Count);
        // Stable: validating the canonical form again gives the same form.
        Assert.Equal(d.Json, Ok(d.Json).Json);
    }

    [Fact]
    public void Newlines_in_runs_become_line_breaks_and_empty_runs_go()
    {
        var d = Ok(D.One("""{"id":"p","type":"paragraph","text":[{"t":"a\nb"},{"t":""},{"t":"c","b":false}]}"""));
        Assert.Contains("""[{"t":"a"},{"br":true},{"t":"b"},{"t":"c"}]""", d.Json);
    }

    [Theory]
    [InlineData("""{"v":2,"rows":[],"refs":[]}""", "doc.version")]
    [InlineData("""{"rows":[],"refs":[]}""", "doc.version")]
    [InlineData("""{"v":1,"refs":[]}""", "doc.invalid|rows")]
    [InlineData("""[1,2]""", "doc.invalid")]
    [InlineData("""not json""", "doc.invalid")]
    public void The_shape_and_version_are_checked(string json, string error) => Assert.Equal(error, Error(json));

    public static TheoryData<string, string> Rejections => new()
    {
        { D.One("""{"id":"p","type":"poem","text":[]}"""), "doc.block_type|rows[0].blocks[0].type" },
        { D.One("""{"id":"bad id","type":"divider"}"""), "doc.id|rows[0].blocks[0].id" },
        { D.Doc(D.Row("r1", D.P("a", "x")) + "," + D.Row("r1", D.P("b", "y"))), "doc.id|rows[1].id" },
        { D.Doc(D.Row("r1", D.P("a", "x")) + "," + D.Row("r2", D.P("a", "y"))), "doc.id|rows[1].blocks[0].id" },
        { D.Doc(D.Row("r1")), "doc.row_blocks|rows[0].blocks" },
        { D.Doc(D.Row("r1", D.P("a", "1"), D.P("b", "2"), D.P("c", "3"), D.P("d", "4"))), "doc.row_blocks|rows[0].blocks" },
        { D.Doc("""{"id":"r","widths":[0.5,0.2],"blocks":[""" + D.P("a", "1") + "," + D.P("b", "2") + "]}"), "doc.widths|rows[0].widths" },
        { D.One("""{"id":"h","type":"heading","level":1,"text":[]}"""), "doc.heading_level|rows[0].blocks[0].level" },
        { D.One("""{"id":"h","type":"heading","level":5,"text":[]}"""), "doc.heading_level|rows[0].blocks[0].level" },
        { D.One("""{"id":"p","type":"paragraph","text":[{"t":"x","href":"javascript:alert(1)"}]}"""), "doc.link|rows[0].blocks[0].text[0].href" },
        { D.One("""{"id":"p","type":"paragraph","text":[{"t":"x","href":"ftp://example.com"}]}"""), "doc.link|rows[0].blocks[0].text[0].href" },
        { D.One("""{"id":"p","type":"paragraph","text":[{"t":"x","href":"mailto:"}]}"""), "doc.link|rows[0].blocks[0].text[0].href" },
        { D.One("""{"id":"p","type":"paragraph","text":[{"t":"x","b":"yes"}]}"""), "doc.invalid|rows[0].blocks[0].text[0].b" },
        { D.One("""{"id":"p","type":"paragraph","text":[{"t":"x","br":true}]}"""), "doc.invalid|rows[0].blocks[0].text[0]" },
        { D.One("""{"id":"p","type":"paragraph","text":[{"ref":"nope"}]}"""), "doc.ref|rows[0].blocks[0].text[0].ref" },
        { D.Doc(D.Row("r", D.P("p", "x")), """{"id":"x","url":"javascript:1"}"""), "doc.ref_url|refs[0].url" },
        { D.Doc(D.Row("r", D.P("p", "x")), """{"id":"x","url":"mailto:a@b.c"}"""), "doc.ref_url|refs[0].url" },
        { D.Doc(D.Row("r", D.P("p", "x")), """{"id":"x"},{"id":"x"}"""), "doc.id|refs[1].id" },
        { D.One("""{"id":"v","type":"video","source":{"embed":{"provider":"youtube","id":"short"}}}"""), "doc.embed|rows[0].blocks[0].source.embed" },
        { D.One("""{"id":"v","type":"video","source":{"embed":{"provider":"vimeo","id":"12a"}}}"""), "doc.embed|rows[0].blocks[0].source.embed" },
        { D.One("""{"id":"v","type":"video","source":{"embed":{"provider":"dailymotion","id":"x7"}}}"""), "doc.embed|rows[0].blocks[0].source.embed" },
        { D.One("""{"id":"v","type":"video","source":{}}"""), "doc.invalid|rows[0].blocks[0].source" },
        { D.One($$$"""{"id":"f","type":"file","file":{{{D.File(extra: ",\"key\":\"AAAA\"")}}}}"""), "doc.file_key|rows[0].blocks[0].file" },
        { D.One($$$"""{"id":"f","type":"file","file":{{{D.File(extra: ",\"iv\":\"AAAA\"")}}}}"""), "doc.file_key|rows[0].blocks[0].file" },
        { D.One($$$"""{"id":"f","type":"file","file":{{{D.File("not-a-guid")}}}}"""), "doc.file|rows[0].blocks[0].file.id" },
        { D.One($$$"""{"id":"f","type":"file","file":{{{D.File().Replace(D.Sha, "abc")}}}}"""), "doc.sha256|rows[0].blocks[0].file.sha256" },
        { D.One($$$"""{"id":"f","type":"file","file":{{{D.File().Replace(D.Sha, new string('g', 64))}}}}"""), "doc.sha256|rows[0].blocks[0].file.sha256" },
        { D.One($$$"""{"id":"f","type":"file","file":{{{D.File()}}},"archive":{"format":"rar","entries":[],"totalEntries":0,"totalSize":0}}"""), "doc.archive|rows[0].blocks[0].archive.format" },
        { D.One($$$"""{"id":"f","type":"file","file":{{{D.File()}}},"archive":{"format":"zip","entries":[{"path":"a","size":1}],"totalEntries":0,"totalSize":0}}"""), "doc.archive|rows[0].blocks[0].archive" },
        { D.One("""{"id":"c","type":"code","language":"c sharp","code":"x"}"""), "doc.code_language|rows[0].blocks[0].language" },
        { D.One("""{"id":"m","type":"math","tex":5}"""), "doc.invalid|rows[0].blocks[0].tex" },
        { D.One($$$"""{"id":"m","type":"math","tex":"{{{new string('x', 5001)}}}"}"""), "doc.too_long|rows[0].blocks[0].tex" },
        { D.One("""{"id":"m","type":"math","tex":"\\def\\a{xxxx}\\a\\a"}"""), "doc.math_macros|rows[0].blocks[0].tex" },
        { D.One("""{"id":"m","type":"math","tex":"\\newcommand{\\a}{x}\\a"}"""), "doc.math_macros|rows[0].blocks[0].tex" },
        { D.One("""{"id":"k","type":"link","url":"file:///etc/passwd"}"""), "doc.link|rows[0].blocks[0].url" },
        { D.One($$$"""{"id":"i","type":"image","file":{{{D.File()}}},"alt":"","exif":{"iso":-1}}"""), "doc.exif|rows[0].blocks[0].exif.iso" },
        { D.One($$$"""{"id":"i","type":"image","file":{{{D.File()}}},"alt":"","exif":{"takenAt":"yesterday"}}"""), "doc.exif|rows[0].blocks[0].exif.takenAt" },
    };

    [Theory]
    [MemberData(nameof(Rejections))]
    public void Every_rule_has_its_error(string json, string error) => Assert.Equal(error, Error(json));

    // ---- tables ----

    private static string Table(string cells, string extra = "") =>
        D.One($$$"""{"id":"t","type":"table","cells":{{{cells}}}{{{extra}}}}""");

    private const string C = """{"text":[{"t":"x"}]}""";

    [Fact]
    public void Merged_cells_cover_exactly_their_null_slots()
    {
        Ok(Table($$$"""[[{"text":[],"rowSpan":2,"colSpan":2},null,{{{C}}}],[null,null,{{{C}}}]]"""));
        Assert.Equal("doc.table|rows[0].blocks[0].cells[0][0]", Error(Table($$$"""[[{"text":[],"colSpan":3},null],[{{{C}}},{{{C}}}]]""")));
        Assert.Equal("doc.table|rows[0].blocks[0].cells[0][1]", Error(Table($$$"""[[{{{C}}},null],[{{{C}}},{{{C}}}]]""")));
        Assert.Equal("doc.table|rows[0].blocks[0].cells[0][0]", Error(Table($$$"""[[{"text":[],"colSpan":2},{{{C}}}],[{{{C}}},{{{C}}}]]""")));
        Assert.Equal("doc.table|rows[0].blocks[0].cells[1]", Error(Table($$$"""[[{{{C}}},{{{C}}}],[{{{C}}}]]""")));
        Assert.Equal("doc.table|rows[0].blocks[0].cells", Error(Table("[]")));
    }

    [Fact]
    public void Table_limits_and_styles_are_checked()
    {
        var wide = "[[" + string.Join(",", Enumerable.Repeat(C, 53)) + "]]";
        Assert.Equal("doc.too_many_columns|52", Error(Table(wide)));
        var tall = "[" + string.Join(",", Enumerable.Repeat("[" + string.Join(",", Enumerable.Repeat(C, 50)) + "]", 41)) + "]";
        Assert.Equal("doc.too_many_cells|2000", Error(Table(tall)));
        Assert.Equal("doc.too_long|rows[0].blocks[0].cells[0][0].formula",
            Error(Table($$$"""[[{"text":[],"formula":"={{{new string('1', 500)}}}"}]]""")));
        Assert.Equal("doc.shade|rows[0].blocks[0].cells[0][0].bg", Error(Table("""[[{"text":[],"bg":"#fff"}]]""")));
        Assert.Equal("doc.shade|rows[0].blocks[0].cells[0][0].color", Error(Table("""[[{"text":[],"color":"crimson"}]]""")));
        Assert.Equal("doc.border|rows[0].blocks[0].cells[0][0].borders.top.style",
            Error(Table("""[[{"text":[],"borders":{"top":{"style":"groove","width":1}}}]]""")));
        Assert.Equal("doc.border|rows[0].blocks[0].cells[0][0].borders.left.width",
            Error(Table("""[[{"text":[],"borders":{"left":{"style":"solid","width":4}}}]]""")));
        Assert.Equal("doc.currency|rows[0].blocks[0].cells[0][0].format.currency",
            Error(Table("""[[{"text":[],"format":{"kind":"currency","currency":"krw"}}]]""")));
        Assert.Equal("doc.currency|rows[0].blocks[0].cells[0][0].format.currency",
            Error(Table("""[[{"text":[],"format":{"kind":"currency"}}]]""")));
        Assert.Equal("doc.table|rows[0].blocks[0].headerRows", Error(Table($$$"""[[{{{C}}}]]""", ""","headerRows":2""")));
        Assert.Equal("doc.widths|rows[0].blocks[0].colWidths", Error(Table($$$"""[[{{{C}}},{{{C}}}]]""", ""","colWidths":[0.5]""")));
    }

    // ---- layout (row spans), as layoutGroups in schema.ts ----

    private static string Spanned(string first, params string[] covered) =>
        D.Doc(string.Join(",", new[] { first }.Concat(covered)));

    [Fact]
    public void A_block_may_run_down_over_the_next_rows()
    {
        Ok(Spanned("""{"id":"a","spans":[2,1],"blocks":[""" + D.P("x", "1") + "," + D.P("y", "2") + "]}", D.Row("b", D.P("z", "3"))));
        Ok(Spanned("""{"id":"a","spans":[3,1,2],"blocks":[""" + D.P("x", "1") + "," + D.P("y", "2") + "," + D.P("w", "4") + "]}",
            D.Row("b", D.P("z", "3")), D.Row("c", D.P("v", "5"), D.P("u", "6"))));
    }

    [Fact]
    public void A_span_past_the_end_is_invalid() =>
        Assert.Equal("doc.invalid|layout", Error(Spanned("""{"id":"a","spans":[3,1],"blocks":[""" + D.P("x", "1") + "," + D.P("y", "2") + "]}",
            D.Row("b", D.P("z", "3")))));

    [Fact]
    public void A_covered_row_needs_one_block_per_free_column() =>
        Assert.Equal("doc.invalid|layout", Error(Spanned("""{"id":"a","spans":[2,1],"blocks":[""" + D.P("x", "1") + "," + D.P("y", "2") + "]}",
            D.Row("b", D.P("z", "3"), D.P("w", "4")))));

    [Fact]
    public void A_covered_row_has_no_spans_or_widths()
    {
        var first = """{"id":"a","spans":[2,1],"blocks":[""" + D.P("x", "1") + "," + D.P("y", "2") + "]}";
        Assert.Equal("doc.invalid|layout", Error(Spanned(first, """{"id":"b","spans":[1],"blocks":[""" + D.P("z", "3") + "]}")));
        Assert.Equal("doc.invalid|layout", Error(Spanned(first, """{"id":"b","widths":[1],"blocks":[""" + D.P("z", "3") + "]}")));
    }

    [Fact]
    public void A_covered_row_is_never_empty()
    {
        // Equal spans leave no free column, and an empty row is no row.
        Assert.Equal("doc.invalid|layout", Error(Spanned("""{"id":"a","spans":[2,2],"blocks":[""" + D.P("x", "1") + "," + D.P("y", "2") + "]}",
            D.Row("b", D.P("z", "3")))));
        Assert.Equal("doc.row_blocks|rows[1].blocks", Error(Spanned("""{"id":"a","spans":[2,1],"blocks":[""" + D.P("x", "1") + "," + D.P("y", "2") + "]}",
            D.Row("b"))));
    }

    [Fact]
    public void A_span_is_at_most_eight_rows()
    {
        var rows = Enumerable.Range(0, 8).Select(i => D.Row($"c{i}", D.P($"z{i}", "z")));
        Assert.Equal("doc.invalid|layout", Error(Spanned("""{"id":"a","spans":[9,1],"blocks":[""" + D.P("x", "1") + "," + D.P("y", "2") + "]}",
            rows.ToArray())));
        Assert.Equal("doc.invalid|layout", Error(Spanned("""{"id":"a","spans":[0],"blocks":[""" + D.P("x", "1") + "]}")));
    }

    // ---- limits ----

    [Fact]
    public void Size_limits_hold()
    {
        Assert.Equal("doc.too_large|2", Error(D.One(D.P("p", new string('x', 2 * 1024 * 1024)))));
        var rows = string.Join(",", Enumerable.Range(0, 2001).Select(i => D.Row($"r{i}", "{\"id\":\"b" + i + "\",\"type\":\"divider\"}")));
        Assert.Equal("doc.too_many_rows|2000", Error(D.Doc(rows)));
        var refs = string.Join(",", Enumerable.Range(0, 501).Select(i => $$$"""{"id":"x{{{i}}}"}"""));
        Assert.Equal("doc.too_many_refs|500", Error(D.Doc(D.Row("r", D.P("p", "x")), refs)));
        var entries = string.Join(",", Enumerable.Range(0, 5001).Select(i => $$$"""{"path":"f{{{i}}}","size":1}"""));
        Assert.Equal("doc.archive_too_large|5000",
            Error(D.One($$$"""{"id":"f","type":"file","file":{{{D.File()}}},"archive":{"format":"zip","entries":[{{{entries}}}],"totalEntries":5001,"totalSize":1}}""")));
    }

    [Theory]
    [InlineData("mailto:someone@example.com", true)]
    [InlineData("mailto:a@example.com,b@example.com?subject=hi", true)]
    [InlineData("https://example.com/path?q=1#x", true)]
    [InlineData("http://example.com", true)]
    [InlineData("https://user@evil.example", false)]
    [InlineData("data:text/html,x", false)]
    [InlineData("//example.com", false)]
    [InlineData("mailto:not an address", false)]
    public void Links_are_http_https_or_mailto(string href, bool ok) => Assert.Equal(ok, DocRules.TryNormalizeHref(href, out _));
}

public class DocShapeTests
{
    private static string Shape(string json)
    {
        Assert.True(DocRules.TryValidate(json, out var d, out var e), e);
        return d.Shape;
    }

    private const string Image = $$$"""{"id":"i","type":"image","file":{"id":"{{{D.FileId}}}","name":"a.png","type":"image/png","size":4,"sha256":"{{{D.Sha}}}"},"alt":"a"}""";

    [Fact]
    public void Text_anywhere_makes_a_text_post() => Assert.Equal("text", Shape(D.Doc(D.Row("a", Image) + "," + D.Row("b", D.P("p", "hi")))));

    [Fact]
    public void One_image_or_one_video_alone_is_a_media_post()
    {
        Assert.Equal("image", Shape(D.Doc(D.Row("a", Image) + "," + D.Row("b", D.P("p", " ")))));
        Assert.Equal("video", Shape(D.One("""{"id":"v","type":"video","source":{"embed":{"provider":"vimeo","id":"76979871"}}}""")));
    }

    [Fact]
    public void Code_or_tables_alone_are_empty()
    {
        Assert.Equal("empty", Shape(D.One("""{"id":"c","type":"code","language":"plaintext","code":"x"}""")));
        Assert.Equal("empty", Shape(D.One("""{"id":"t","type":"table","cells":[[{"text":[{"t":"x"}]}]]}""")));
        Assert.Equal("empty", Shape(D.Doc(D.Row("a", Image) + "," + D.Row("b", Image.Replace("\"i\"", "\"j\"")))));
        Assert.Equal("empty", Shape(D.Doc("")));
    }

    [Fact]
    public void The_publishing_rule_rejects_empty_documents()
    {
        static Dictionary<string, string[]> Errors(string body)
        {
            EntryRules.TryValidate(true, "public", null, "제목", body, null, null, null, null, out _, out var e, format: "doc");
            return e;
        }
        Assert.Equal(["doc.empty"], Errors(D.One("""{"id":"c","type":"code","language":"plaintext","code":"x"}"""))["body"]);
        Assert.Equal(["doc.empty"], Errors("")["body"]);
        Assert.Empty(Errors(D.One(Image)));
    }
}

public class DocEntryRulesTests
{
    [Fact]
    public void A_plain_document_post_gets_its_text_and_its_files()
    {
        Assert.True(EntryRules.TryValidate(true, "public", null, "제목", D.Full(), null,
            [Guid.NewGuid()], null, null, out var draft, out var errors, format: "doc"), string.Join(",", errors.Values.SelectMany(v => v)));
        Assert.True(draft.IsDoc);
        Assert.StartsWith("{\"v\":1,\"rows\":[\n", draft.Body);
        Assert.Contains("Beside two", draft.BodyText);
        // The files are the document's (fileIds is ignored), each once.
        Assert.Equal([Guid.Parse("01938a2e-1111-7000-8000-000000000002"), Guid.Parse(D.FileId)], draft.FileIds);
        Assert.Equal(2, draft.DocFiles!.Count);
    }

    [Fact]
    public void Comments_are_documents_with_the_comments_features()
    {
        Assert.False(EntryRules.TryValidate(false, "public", null, null, D.Full(), null, null, null, null, out _, out var e, format: "doc"));
        Assert.Equal(["editor.not_allowed|heading|rows[0].blocks[0]"], e["body"]);
        Assert.False(e.ContainsKey("format"));
        Assert.False(EntryRules.TryValidate(true, "public", null, "t", "x", null, null, null, null, out _, out e, format: "html"));
        Assert.Equal(["doc.format"], e["format"]);
    }

    [Fact]
    public void Text_posts_stay_as_they_were()
    {
        Assert.True(EntryRules.TryValidate(true, "public", null, "t", "{\"v\":1}", null, null, null, null, out var d, out _));
        Assert.Equal("text", d.Format);
        Assert.Null(d.BodyText);
        Assert.Equal("{\"v\":1}", d.Body);
    }

    [Fact]
    public void A_protected_document_is_ciphertext_with_up_to_200_files()
    {
        var protection = new ProtectionInput(600_000, Convert.ToBase64String(new byte[16]), Convert.ToBase64String(new byte[12]),
            Convert.ToBase64String(new byte[48]));
        var files = Enumerable.Range(0, 200).Select(_ => Guid.NewGuid()).ToArray();
        Assert.True(EntryRules.TryValidate(true, "protected", null, "t", null, null, files, null, protection, out var d, out _, format: "doc"));
        Assert.Equal("doc", d.Format);
        Assert.Equal(200, d.FileIds.Count);
        Assert.False(EntryRules.TryValidate(true, "protected", null, "t", null, null, [.. files, Guid.NewGuid()], null, protection,
            out _, out var e, format: "doc"));
        Assert.Equal(["file.too_many|200"], e["fileIds"]);
        Assert.False(EntryRules.TryValidate(true, "protected", null, "t", D.Full(), null, null, null, protection, out _, out e, format: "doc"));
        Assert.Equal(["protection.invalid"], e["body"]);
    }

    [Fact]
    public void The_body_converter_takes_a_string_or_the_document_itself()
    {
        var opts = new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web);
        var a = System.Text.Json.JsonSerializer.Deserialize<CreateEntryRequest>("""{"title":"t","format":"doc","body":{"v":1,"rows":[]}}""", opts)!;
        Assert.Equal("""{"v":1,"rows":[]}""", a.Body);
        var b = System.Text.Json.JsonSerializer.Deserialize<CreateEntryRequest>("""{"title":"t","body":"plain"}""", opts)!;
        Assert.Equal("plain", b.Body);
        Assert.Null(b.Format);
    }
}

public class DocTextTests
{
    [Fact]
    public void Text_follows_docText_in_schema_ts()
    {
        Assert.True(DocRules.TryValidate(D.Full(), out var d, out _));
        Assert.Equal(string.Join("\n\n",
            "제목 굵게",
            "Hello link\nnext npm i",
            "Quoted",
            "one", "two",
            "Item", "Price", "Tea", "3", "Sum", "Prices",
            "The cat",
            "Beside one",
            "Beside two",
            "Clip",
            "var x = 1;",
            "a.zip",
            "e^{i\\pi}+1=0",
            "A post\nAbout it\nhttps://example.org/post"), d.Text);
    }

    [Fact]
    public void Empty_and_whitespace_paragraphs_add_nothing()
    {
        Assert.True(DocRules.TryValidate(D.Doc(D.Row("a", D.P("p", "  ")) + "," + D.Row("b", D.P("q", "x"))), out var d, out _));
        Assert.Equal("x", d.Text);
        Assert.Equal("", DocText.Of("not json"));
    }

    [Fact]
    public void Prose_is_the_paragraphs_lists_and_quotes_only()
    {
        Assert.True(DocRules.TryValidate(D.Full(), out var d, out _));
        // No heading, table, caption, code, file, equation or link card: only what reads as the post.
        Assert.Equal(string.Join("\n\n", "Hello link\nnext npm i", "Quoted", "one", "two", "Beside one", "Beside two"),
            DocText.Prose(d.Root));
    }

    [Fact]
    public void Excerpts_are_cut_from_the_prose_without_splitting_a_character()
    {
        var doc = D.Doc(D.Row("a", D.P("p", "가나다라마")));
        Assert.Equal("가나다", DocText.Excerpt(doc, 3));
        Assert.Equal("가나다라마", DocText.Excerpt(doc, 300));
        var emoji = D.Doc(D.Row("a", D.P("p", "ab😀cd")));
        Assert.Equal("ab", DocText.Excerpt(emoji, 3)); // never half of the emoji's surrogate pair
        Assert.Equal("", DocText.Excerpt("not json", 300));
        Assert.Equal("", DocText.Excerpt(null, 300));
    }
}

public class DocTranslationTests
{
    /// <summary>A stand-in provider: upper-cases the text between tags and keeps the markup.</summary>
    private static string Shout(string body) => Regex.Replace(body, "(?<=>|^)([^<]+)(?=<|$)", m => m.Value.ToUpperInvariant());

    private static (DocTranslation.Prepared P, ValidDoc Source) Prepare()
    {
        Assert.True(DocRules.TryValidate(D.Full(), out var d, out var e), e);
        return (DocTranslation.Prepare(d.Root), d);
    }

    [Fact]
    public void Segments_hold_only_text_with_light_markup()
    {
        var (p, _) = Prepare();
        Assert.Contains("""<seg id="2">Hello <a id="1"><i>link</i></a><ref id="1"/><br/>next <code id="1"/></seg>""", p.Body);
        Assert.Contains("<seg id=\"1\">제목 <b>굵게</b></seg>", p.Body);
        Assert.Contains(">A cat<", p.Body);            // alt text
        Assert.Contains(">First source<", p.Body);     // a reference's title
        Assert.Contains(">p. 3<", p.Body);             // and note
        // Never sent: URLs, code, math, files, link cards, ids, formula cells.
        foreach (var never in new[] { "https://", "var x", "\\pi", "a.zip", "A post", "Example", "dQw4w9WgXcQ", "SUM", "npm i" })
            Assert.DoesNotContain(never, p.Body);
    }

    [Fact]
    public void A_translation_is_rebuilt_into_the_same_structure()
    {
        var (p, source) = Prepare();
        var (outcome, text) = DocTranslation.Finish(p, new TranslationOutcome(true, "T", Shout(p.Body)));
        Assert.True(outcome.Ok, outcome.Error);
        Assert.True(DocRules.TryValidate(outcome.Body, out var t, out _));
        Assert.Contains("HELLO ", text);
        Assert.Contains("BESIDE TWO", text);
        Assert.Contains("var x = 1;", text);           // code untouched
        // Same rows, blocks, ids, files, citations and links; only the words changed.
        static string Skeleton(string json) => Regex.Replace(json, "\"(t|alt|title|note)\":\"[^\"]*\"", "\"$1\":\"\"");
        Assert.Equal(Skeleton(source.Json), Skeleton(t.Json));
        Assert.Contains("{\"t\":\"LINK\",\"i\":true,\"href\":\"https://example.com/a\"}", t.Json);
        Assert.Contains("{\"t\":\"npm i\",\"code\":true}", t.Json);
    }

    [Fact]
    public void Tags_may_move_within_a_segment()
    {
        var (p, _) = Prepare();
        var moved = p.Body.Replace("""Hello <a id="1"><i>link</i></a><ref id="1"/><br/>next <code id="1"/>""",
            """<a id="1"><i>링크</i></a> 안녕<ref id="1"/><br/><code id="1"/> 다음""");
        Assert.True(DocTranslation.TryRebuild(p, moved, out var doc));
        Assert.Contains("{\"t\":\"링크\",\"i\":true,\"href\":\"https://example.com/a\"}", doc.ToJsonString(new() { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));
    }

    public static TheoryData<string> Corruptions => new()
    {
        """<ref id="1"/>""",                                  // a citation dropped
        """<br/>""",                                          // a line break dropped
        """<code id="1"/>""",                                 // a code run dropped
        """<a id="1">""",                                     // a link unbalanced
    };

    [Theory]
    [MemberData(nameof(Corruptions))]
    public void A_reply_that_breaks_the_markup_fails(string drop)
    {
        var (p, _) = Prepare();
        var seg2 = Regex.Match(p.Body, "<seg id=\"2\">.*?</seg>").Value;
        var bad = p.Body.Replace(seg2, seg2.Replace(drop, ""));
        Assert.False(DocTranslation.Finish(p, new TranslationOutcome(true, "T", bad)).Outcome.Ok);
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("duplicate")]
    [InlineData("foreign-link")]
    [InlineData("foreign-tag")]
    [InlineData("chatter")]
    [InlineData("plain-with-tags")]
    public void Replies_that_do_not_match_the_source_fail(string kind)
    {
        var (p, _) = Prepare();
        var body = kind switch
        {
            "missing" => Regex.Replace(p.Body, "<seg id=\"3\">.*?</seg>", ""),
            "duplicate" => p.Body + "\n\n<seg id=\"3\">again</seg>",
            "foreign-link" => p.Body.Replace("<a id=\"1\">", "<a id=\"7\">"),
            "foreign-tag" => p.Body.Replace("Quoted", "<script>x</script>"),
            "chatter" => "Here is your translation:\n" + p.Body,
            _ => Regex.Replace(p.Body, ">A cat<", "><b>A cat</b><"),
        };
        Assert.False(DocTranslation.Finish(p, new TranslationOutcome(true, "T", body)).Outcome.Ok);
    }

    [Fact]
    public void A_document_without_text_needs_no_segments()
    {
        Assert.True(DocRules.TryValidate(D.One("""{"id":"c","type":"code","language":"plaintext","code":"x"}"""), out var d, out _));
        var p = DocTranslation.Prepare(d.Root);
        Assert.Equal("", p.Body);
        Assert.True(DocTranslation.Finish(p, new TranslationOutcome(true, "T", "")).Outcome.Ok);
    }

    [Fact]
    public void The_system_prompt_explains_the_segments() =>
        Assert.Contains("<seg id=\"N\">", TranslationRules.SystemPrompt);
}

public class DocThumbnailTests
{
    private static string Img(string id) => $$$"""{"id":"{{{id}}}","type":"image","file":{"id":"{{{D.FileId}}}","name":"a.png","type":"image/png","size":4,"sha256":"{{{D.Sha}}}"},"alt":"{{{id}}} alt"}""";
    private static string Vid(string id, bool poster) => $$$"""{"id":"{{{id}}}","type":"video","source":{"embed":{"provider":"youtube","id":"dQw4w9WgXcQ"}}{{{(poster ? ",\"poster\":{\"preview\":{\"id\":\"01938a2e-1111-7000-8000-0000000000aa\",\"width\":480,\"height\":360}}" : "")}}}}""";

    private static string? Pick(string rows, string? chosen = null)
    {
        var json = D.Doc(rows).TrimEnd('}') + (chosen is null ? "}" : $",\"thumbnail\":\"{chosen}\"}}");
        Assert.True(DocRules.TryValidate(json, out var d, out var e), e);
        return d.Thumbnail?["id"]?.GetValue<string>();
    }

    [Fact]
    public void The_first_image_by_default() =>
        Assert.Equal("i1", Pick(D.Row("a", Vid("v1", true)) + "," + D.Row("b", Img("i1"), Img("i2"))));

    [Fact]
    public void The_chosen_image_or_video_wins()
    {
        Assert.Equal("i2", Pick(D.Row("a", Img("i1"), Img("i2")), "i2"));
        Assert.Equal("v1", Pick(D.Row("a", Img("i1")) + "," + D.Row("b", Vid("v1", true)), "v1"));
    }

    [Fact]
    public void A_video_needs_a_poster_and_comes_after_images()
    {
        Assert.Equal("v2", Pick(D.Row("a", Vid("v1", false)) + "," + D.Row("b", Vid("v2", true))));
        Assert.Null(Pick(D.Row("a", Vid("v1", false), D.P("p", "x"))));
        Assert.Null(Pick(D.Row("a", D.P("p", "x"))));
    }

    [Fact]
    public void A_chosen_block_that_is_gone_falls_back_to_the_first_image()
    {
        // The id names no block any more (the editor removed it): as thumbnailBlock, the first image.
        Assert.True(DocRules.TryValidate(D.Doc(D.Row("a", Img("i1"))), out var d, out _));
        d.Root["thumbnail"] = "gone";
        Assert.Equal("i1", DocText.ThumbnailBlock(d.Root)?["id"]?.GetValue<string>());
    }

    [Fact]
    public void A_thumbnail_must_name_an_image_or_a_video_with_a_poster()
    {
        foreach (var (rows, chosen) in new[] { (D.Row("a", D.P("p", "x")), "p"), (D.Row("a", Vid("v", false), D.P("p", "x")), "v"), (D.Row("a", Img("i")), "nope") })
        {
            var json = D.Doc(rows).TrimEnd('}') + $",\"thumbnail\":\"{chosen}\"}}";
            Assert.False(DocRules.TryValidate(json, out _, out var e));
            Assert.Equal("doc.thumbnail|thumbnail", e);
        }
    }

    [Fact]
    public void The_choice_survives_normalization()
    {
        var json = D.Doc(D.Row("a", Img("i1"), Img("i2"))).TrimEnd('}') + ",\"thumbnail\":\"i2\"}";
        Assert.True(DocRules.TryValidate(json, out var d, out _));
        Assert.EndsWith(",\"thumbnail\":\"i2\"}", d.Json);
        Assert.Empty(d.PreviewImages);
        Assert.Equal("file:" + D.FileId, Bytelog.Api.Docs.EntryThumbnails.PickOf(d.Root)!.Source);
    }

    [Fact]
    public void Poster_files_count_as_images_and_previews_are_checked_later()
    {
        var poster = "{\"id\":\"v\",\"type\":\"video\",\"source\":{\"embed\":{\"provider\":\"vimeo\",\"id\":\"1\"}},\"poster\":{\"file\":{\"id\":\"" + D.FileId
            + "\",\"name\":\"f.png\",\"type\":\"image/png\",\"size\":4,\"sha256\":\"" + D.Sha
            + "\"},\"preview\":{\"id\":\"01938a2e-1111-7000-8000-0000000000bb\",\"width\":10,\"height\":10}}}";
        Assert.True(DocRules.TryValidate(D.One(poster), out var d, out var e), e);
        Assert.True(d.Files.Single().Image);
        Assert.Equal("01938a2e-1111-7000-8000-0000000000bb", d.PreviewImages.Single().Id.ToString());
        var pick = Bytelog.Api.Docs.EntryThumbnails.PickOf(d.Root)!;
        Assert.True(pick.Video);
    }
}

public class DocCodeEmbedTests
{
    private static string Code(string extra, string code = "a\\nb\\nc") =>
        D.One($$$"""{"id":"c","type":"code","language":"python","code":"{{{code}}}"{{{extra}}}}""");

    private const string Git = """{"kind":"git","provider":"github","host":"github.com","repo":"owner/repo","path":"src/a.py","commit":"0123456789abcdef0123456789abcdef01234567","ref":"main","url":"https://github.com/owner/repo/blob/0123456789abcdef0123456789abcdef01234567/src/a.py#L10-L12"}""";

    [Fact]
    public void Embedded_lines_match_the_code()
    {
        Assert.True(DocRules.TryValidate(Code(""","lines":{"start":10,"end":12},"source":""" + Git), out var d, out var e), e);
        Assert.Contains("\"lines\":{\"start\":10,\"end\":12}", d.Json);
        Assert.Contains("\"commit\":\"0123456789abcdef0123456789abcdef01234567\"", d.Json);
        // Trailing empty lines of a range are kept as they are.
        Assert.True(DocRules.TryValidate(Code(""","lines":{"start":1,"end":3}""", "a\\nb\\n"), out _, out e), e);
    }

    [Theory]
    [InlineData(""","lines":{"start":10,"end":11}""")]
    [InlineData(""","lines":{"start":0,"end":2}""")]
    [InlineData(""","lines":{"start":5,"end":4}""")]
    public void Wrong_ranges_are_rejected(string extra)
    {
        Assert.False(DocRules.TryValidate(Code(extra), out _, out var e));
        Assert.Equal("doc.code_lines|rows[0].blocks[0].lines", e);
    }

    [Theory]
    [InlineData("\"provider\":\"github\"", "\"provider\":\"bitbucket\"")]
    [InlineData("\"host\":\"github.com\"", "\"host\":\"not a host\"")]
    [InlineData("\"path\":\"src/a.py\"", "\"path\":\"../etc/passwd\"")]
    [InlineData("\"repo\":\"owner/repo\"", "\"repo\":\"\"")]
    [InlineData("\"commit\":\"0123456789abcdef0123456789abcdef01234567\"", "\"commit\":\"main\"")]
    [InlineData("\"url\":\"https://github.com", "\"url\":\"http://github.com")]
    public void Bad_sources_are_rejected(string from, string to)
    {
        Assert.False(DocRules.TryValidate(Code(""","source":""" + Git.Replace(from, to)), out _, out var e));
        Assert.StartsWith("doc.code_source|rows[0].blocks[0].source", e);
    }

    [Fact]
    public void Other_sources_need_no_commit_and_files_are_file_refs()
    {
        var other = """{"kind":"git","provider":"other","host":"example.com","repo":"x","path":"a.txt","commit":"","url":"https://example.com/a.txt"}""";
        Assert.True(DocRules.TryValidate(Code(""","source":""" + other), out _, out var e), e);
        var file = $$$""","source":{"kind":"file","file":{"id":"{{{D.FileId}}}","name":"a.py","type":"text/x-python","size":4,"sha256":"{{{D.Sha}}}"}}""";
        Assert.True(DocRules.TryValidate(Code(file), out var d, out e), e);
        Assert.Single(d.Files);
    }
}

public class DocNoteTests
{
    private static string Para(string runs) => $$$"""{"id":"p","type":"paragraph","text":[{{{runs}}}]}""";

    private static ValidDoc Valid(string runs)
    {
        Assert.True(DocRules.TryValidate(D.One(Para(runs)), out var d, out var e), e);
        return d;
    }

    [Fact]
    public void A_note_is_one_trimmed_line_and_an_empty_one_is_none()
    {
        var d = Valid("""{"t":"곁말 붙은 말","note":"  첫 줄\n둘째 줄 "},{"t":" 그냥","note":"   "}""");
        var runs = d.Root["rows"]![0]!["blocks"]![0]!["text"]!.AsArray();
        Assert.Equal("첫 줄 둘째 줄", runs[0]!["note"]!.GetValue<string>());
        Assert.Null(runs[1]!["note"]);
    }

    [Fact]
    public void A_note_is_text_of_limited_length()
    {
        Assert.False(DocRules.TryValidate(D.One(Para($$$"""{"t":"x","note":"{{{new string('가', DocRules.MaxNoteLength + 1)}}}"}""")), out _, out var e));
        Assert.Equal("doc.too_long|rows[0].blocks[0].text[0].note", e);
        Assert.False(DocRules.TryValidate(D.One(Para("""{"t":"x","note":3}""")), out _, out e));
        Assert.StartsWith("doc.invalid|rows[0].blocks[0].text[0].note", e);
        Assert.True(DocRules.TryValidate(D.One(Para($$$"""{"t":"x","note":"{{{new string('가', DocRules.MaxNoteLength)}}}"}""")), out _, out _));
    }

    [Fact]
    public void A_notes_span_and_its_text_are_translated_apart()
    {
        var d = Valid("""{"t":"앞 "},{"t":"곁말","note":"설명"},{"t":"굵게","b":true,"note":"설명"},{"t":" 뒤 "},{"t":"또","note":"다른 설명"}""");
        var p = DocTranslation.Prepare(d.Root);
        Assert.Equal("""<seg id="1">앞 <note id="1">곁말</note><note id="1"><b>굵게</b></note> 뒤 <note id="2">또</note></seg>""" + "\n\n"
            + """<seg id="2">설명</seg>""" + "\n\n" + """<seg id="3">다른 설명</seg>""", p.Body);

        var reply = """<seg id="1">before <note id="1">aside <b>bold</b></note> after <note id="2">again</note></seg>""" + "\n\n"
            + """<seg id="2">explained</seg>""" + "\n\n" + """<seg id="3">another</seg>""";
        var (outcome, _) = DocTranslation.Finish(p, new TranslationOutcome(true, "T", reply));
        Assert.True(outcome.Ok, outcome.Error);
        Assert.Contains("""{"t":"aside ","note":"explained"},{"t":"bold","b":true,"note":"explained"},{"t":" after "},{"t":"again","note":"another"}""", outcome.Body);
    }

    [Theory]
    [InlineData("""<seg id="1">before aside after <note id="2">again</note></seg>""")]                       // a note dropped
    [InlineData("""<seg id="1">before <note id="3">aside</note> after <note id="2">again</note></seg>""")]    // a note that isn't there
    [InlineData("""<seg id="1">before <note id="1">aside after <note id="2">again</note></seg>""")]          // unbalanced
    [InlineData("""<seg id="1">before <note id="1">aside</note> after <note id="2">again</note></seg>""" + "\n\n<seg id=\"2\"><b>x</b></seg>")]
    public void A_reply_that_breaks_the_notes_fails(string seg1)
    {
        var d = Valid("""{"t":"앞 "},{"t":"곁말","note":"설명"},{"t":" 뒤 "},{"t":"또","note":"다른 설명"}""");
        var p = DocTranslation.Prepare(d.Root);
        var rest = seg1.Contains("<seg id=\"2\">") ? "\n\n<seg id=\"3\">another</seg>" : "\n\n<seg id=\"2\">explained</seg>\n\n<seg id=\"3\">another</seg>";
        Assert.False(DocTranslation.Finish(p, new TranslationOutcome(true, "T", seg1 + rest)).Outcome.Ok);
    }

    [Fact]
    public void The_system_prompt_names_the_note_tag() =>
        Assert.Contains("<note id=\"N\">", TranslationRules.SystemPrompt);
}

public class DocImageSizeTests
{
    private static string Image(string size) =>
        $$$"""{"id":"i","type":"image","file":{{{D.File()}}},"alt":"고양이"{{{size}}}}""";

    [Theory]
    [InlineData(10)]
    [InlineData(55)]
    [InlineData(100)]
    public void A_size_is_a_whole_percentage_of_the_column(int size)
    {
        Assert.True(DocRules.TryValidate(D.One(Image($",\"size\":{size}")), out var d, out var e), e);
        Assert.Equal(size, d.Root["rows"]![0]!["blocks"]![0]!["size"]!.GetValue<long>());
    }

    [Fact]
    public void No_size_is_its_own_size()
    {
        Assert.True(DocRules.TryValidate(D.One(Image("")), out var d, out var e), e);
        Assert.Null(d.Root["rows"]![0]!["blocks"]![0]!["size"]);
    }

    [Theory]
    [InlineData("9")]
    [InlineData("101")]
    [InlineData("0")]
    [InlineData("-50")]
    [InlineData("50.5")]
    [InlineData("\"50\"")]
    [InlineData("true")]
    public void Other_sizes_are_refused(string size)
    {
        Assert.False(DocRules.TryValidate(D.One(Image($",\"size\":{size}")), out _, out var e));
        Assert.Equal("doc.invalid|rows[0].blocks[0].size", e);
    }

    [Fact]
    public void A_translation_keeps_the_size()
    {
        Assert.True(DocRules.TryValidate(D.One(Image(",\"size\":40")), out var d, out var e), e);
        var p = DocTranslation.Prepare(d.Root);
        var (outcome, _) = DocTranslation.Finish(p, new TranslationOutcome(true, "T", p.Body.Replace("고양이", "A cat")));
        Assert.True(outcome.Ok, outcome.Error);
        Assert.Contains("\"alt\":\"A cat\"", outcome.Body);
        Assert.Contains("\"size\":40", outcome.Body);
    }
}

public class DocRefKindTests
{
    private static readonly System.Text.Json.JsonSerializerOptions Js = new() { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    private static string Doc(string refJson) =>
        $$$"""{"v":1,"rows":[{"id":"r","blocks":[{"id":"p","type":"paragraph","text":[{"t":"x"},{"ref":"a"}]}]}],"refs":[{{{refJson}}}]}""";

    private static JsonNode Ref(string refJson)
    {
        Assert.True(DocRules.TryValidate(Doc(refJson), out var d, out var e), e);
        return d.Root["refs"]![0]!;
    }

    [Fact]
    public void A_web_page_needs_no_kind_and_keeps_only_its_fields()
    {
        var r = Ref("""{"id":"a","title":"웹","url":"https://a.example/x","authors":"홍길동","date":"2024","entryId":"AbCdEfGh1234","note":"메모"}""");
        Assert.Equal("""{"id":"a","authors":"홍길동","title":"웹","url":"https://a.example/x","note":"메모"}""", r.ToJsonString(Js));
        Assert.Equal(r.ToJsonString(Js), Ref("""{"id":"a","kind":"web","title":"웹","url":"https://a.example/x","authors":"홍길동","note":"메모"}""").ToJsonString(Js));
    }

    [Fact]
    public void A_publication_keeps_every_citation_field_and_a_normalized_doi()
    {
        var r = Ref("""{"id":"a","kind":"publication","authors":"Kim, J.","date":"2024-05","title":"A paper","publisher":"ACM","volume":"3","issue":"2","pageStart":"10","pageEnd":"20","doi":"https://doi.org/10.1145/12345","url":""}""");
        Assert.Equal("""{"id":"a","kind":"publication","authors":"Kim, J.","date":"2024-05","title":"A paper","publisher":"ACM","volume":"3","issue":"2","pageStart":"10","pageEnd":"20","doi":"10.1145/12345"}""",
            r.ToJsonString(Js));
    }

    [Fact]
    public void A_post_of_this_site_is_its_id_and_a_title()
    {
        var r = Ref("""{"id":"a","kind":"entry","entryId":"AbCdEfGh1234","title":"다른 글","url":"https://drop.example/"}""");
        Assert.Equal("""{"id":"a","kind":"entry","entryId":"AbCdEfGh1234","title":"다른 글"}""", r.ToJsonString(Js));
    }

    [Theory]
    [InlineData("""{"id":"a","kind":"book","title":"t"}""", "doc.invalid|refs[0].kind")]
    [InlineData("""{"id":"a","kind":"entry"}""", "doc.ref_entry|refs[0].entryId")]
    [InlineData("""{"id":"a","kind":"entry","entryId":"https://x.example/e/AbCdEfGh1234"}""", "doc.ref_entry|refs[0].entryId")]
    [InlineData("""{"id":"a","kind":"publication","title":"t","date":"2024-13-01"}""", "doc.ref_date|refs[0].date")]
    [InlineData("""{"id":"a","kind":"publication","title":"t","doi":"11.1/x"}""", "doc.ref_doi|refs[0].doi")]
    [InlineData("""{"id":"a","kind":"publication","title":"t","pageEnd":"9"}""", "doc.invalid|refs[0].pageStart")]
    [InlineData("""{"id":"a","kind":"publication","title":"t","doi":"10.1000/x","url":"https://x.example/"}""", "doc.invalid|refs[0].url")]
    [InlineData("""{"id":"a","kind":"publication","title":"t","url":"javascript:alert(1)"}""", "doc.ref_url|refs[0].url")]
    [InlineData("""{"id":"a","kind":"publication","title":"t","volume":"123456789012345678901"}""", "doc.too_long|refs[0].volume")]
    public void Malformed_references_are_refused(string refJson, string error)
    {
        Assert.False(DocRules.TryValidate(Doc(refJson), out _, out var e));
        Assert.Equal(error, e);
    }

    [Fact]
    public void A_translation_keeps_a_publications_title_and_translates_the_rest()
    {
        Assert.True(DocRules.TryValidate(D.Doc(D.Row("r", D.P("p", "x")),
            """{"id":"a","kind":"publication","authors":"김","title":"원제","note":"설명"},{"id":"b","title":"웹 제목"}"""), out var d, out var e), e);
        var p = DocTranslation.Prepare(d.Root);
        Assert.DoesNotContain("원제", p.Body);
        Assert.Contains("웹 제목", p.Body);
        var (outcome, _) = DocTranslation.Finish(p, new TranslationOutcome(true, "T", p.Body.Replace("x", "y").Replace("설명", "note").Replace("웹 제목", "Web title")));
        Assert.True(outcome.Ok, outcome.Error);
        Assert.Contains("\"title\":\"원제\"", outcome.Body);
        Assert.Contains("\"kind\":\"publication\"", outcome.Body);
        Assert.Contains("\"title\":\"Web title\"", outcome.Body);
    }
}
