using System.Text.Json;
using Bytelog.Api.Entries;
using Bytelog.Api.Revisions;

namespace Bytelog.Api.Tests;

/// <summary>
/// What the guestbook takes: public or private, a document with the guestbook's editor features (by
/// default plain paragraphs and pictures). Every other block, mark and field is refused, on every path
/// content is stored by: a new entry, an edit, a reply (member or guest), a restored revision and a draft.
/// </summary>
public class GuestbookRulesTests
{
    private const string Img = "01938a2e-1111-7000-8000-0000000000aa";

    private static string Image(string id = "img", string extra = "") =>
        $$$"""{"id":"{{{id}}}","type":"image","file":{"id":"{{{Img}}}","name":"cat.jpg","type":"image/jpeg","size":4,"sha256":"{{{D.Sha}}}"},"alt":"고양이"{{{extra}}}}""";

    private static string Para(string id, string runs) => $$$"""{"id":"{{{id}}}","type":"paragraph","text":[{{{runs}}}]}""";

    private static string Rows(params string[] blocks) => D.Doc(string.Join(",", blocks.Select((b, i) => D.Row($"r{i}", b))));

    private static readonly string Hello = Rows(Para("p", """{"t":"안녕하세요"},{"br":true},{"t":"둘째 줄"}"""));

    /// <summary>An entry as the guestbook endpoints and the entry endpoints check it (create, edit, reply).</summary>
    private static (bool Ok, EntryDraft Draft, Dictionary<string, string[]> Errors) Check(
        string? body, bool isRoot = true, string? visibility = null, string? format = "doc", bool images = true,
        string? title = null, string? category = null, string[]? tags = null, Guid[]? files = null,
        EntryReferenceInput[]? refs = null, ProtectionInput? protection = null, string? lang = null, string[]? translateTo = null)
    {
        var ok = EntryRules.TryValidate(isRoot, visibility, category, title, body, tags, files, refs, protection, out var d, out var e,
            lang, translateTo, format, EntryKinds.Guestbook, images);
        return (ok, d, e);
    }

    private static string Only(Dictionary<string, string[]> errors) => string.Join(" ", errors.Select(kv => $"{kv.Key}:{string.Join(",", kv.Value)}"));

    // ---- what is allowed -----------------------------------------------------------------------------

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void Plain_paragraphs_with_line_breaks_are_fine_for_entries_and_replies(bool isRoot)
    {
        var r = Check(Hello, isRoot);
        Assert.True(r.Ok, Only(r.Errors));
        Assert.Equal(EntryKinds.Guestbook, r.Draft.Kind);
        Assert.True(r.Draft.IsDoc);
        Assert.Null(r.Draft.Title);
        Assert.Null(r.Draft.Lang);
        Assert.Contains("둘째 줄", r.Draft.BodyText);
    }

    [Fact]
    public void Pictures_with_their_size_and_camera_facts_are_fine()
    {
        var picture = Image(extra: ""","width":800,"height":600,"exif":{"make":"Apple","model":"iPhone 15","iso":100,"gps":"37,127"}""");
        var r = Check(Rows(Para("p", """{"t":"사진"}"""), picture));
        Assert.True(r.Ok, Only(r.Errors));
        Assert.Single(r.Draft.DocFiles!);
        Assert.True(r.Draft.DocFiles![0].Image);
        // GPS never survives into a stored document.
        Assert.DoesNotContain("gps", r.Draft.Body);
    }

    [Fact]
    public void Pictures_alone_are_an_entry_even_several()
    {
        Assert.True(Check(Rows(Image())).Ok);
        var two = Rows(Image("a"), Image("b"));
        Assert.True(Check(two).Ok, Only(Check(two).Errors));
    }

    [Theory]
    [InlineData(null, Visibility.Public)]
    [InlineData("public", Visibility.Public)]
    [InlineData("private", Visibility.Private)]
    public void Public_or_private(string? raw, Visibility expected)
        => Assert.Equal(expected, Check(Hello, visibility: raw).Draft.Visibility);

    [Fact]
    public void Nothing_written_is_empty()
    {
        Assert.Equal(["doc.empty"], Check(Rows(Para("p", ""))).Errors["body"]);
        Assert.Equal(["doc.empty"], Check(null).Errors["body"]);
    }

    // ---- blocks -----------------------------------------------------------------------------------------

    /// <summary>Blocks the guestbook has not by default, by their feature key.</summary>
    public static TheoryData<string, string> OtherBlocks => new()
    {
        { "heading", """{"id":"x","type":"heading","level":2,"text":[{"t":"제목"}]}""" },
        { "list", """{"id":"x","type":"list","ordered":false,"items":[[{"t":"하나"}]]}""" },
        { "quote", """{"id":"x","type":"quote","text":[{"t":"인용"}]}""" },
        { "divider", """{"id":"x","type":"divider"}""" },
        { "table", """{"id":"x","type":"table","cells":[[{"text":[{"t":"칸"}]}]]}""" },
        { "math", """{"id":"x","type":"math","tex":"e=mc^2"}""" },
        { "video", """{"id":"x","type":"video","source":{"embed":{"provider":"youtube","id":"dQw4w9WgXcQ"}}}""" },
        { "code", """{"id":"x","type":"code","language":"plaintext","code":"x"}""" },
        { "file", $$$"""{"id":"x","type":"file","file":{{{D.File()}}}}""" },
        { "linkCard", """{"id":"x","type":"link","url":"https://example.com/"}""" },
        // Plugins' code never gets data guests wrote.
        { "plugin:callout", """{"id":"x","type":"plugin","plugin":"callout","block":"box","v":1,"data":{"tone":"info","text":"x"},"fallback":"x"}""" },
    };

    [Theory]
    [MemberData(nameof(OtherBlocks))]
    public void Every_other_block_is_refused_where_it_is(string key, string block)
    {
        var r = Check(Rows(Para("p", """{"t":"앞"}"""), block));
        Assert.False(r.Ok, key);
        Assert.Equal([$"editor.not_allowed|{key}|rows[1].blocks[0]"], r.Errors["body"]);
        // In a reply, and when it is the whole body, all the same.
        Assert.Equal([$"editor.not_allowed|{key}|rows[0].blocks[0]"], Check(Rows(block), isRoot: false).Errors["body"]);
    }

    // ---- inline ------------------------------------------------------------------------------------------

    [Theory]
    [InlineData("b", "bold")]
    [InlineData("i", "italic")]
    [InlineData("u", "underline")]
    [InlineData("s", "strike")]
    [InlineData("code", "inlineCode")]
    public void Every_mark_is_refused(string mark, string key)
    {
        var r = Check(Rows(Para("p", $$$"""{"t":"보통 "},{"t":"꾸밈","{{{mark}}}":true}""")));
        Assert.Equal([$"editor.not_allowed|{key}|rows[0].blocks[0].text[1]"], r.Errors["body"]);
    }

    [Fact]
    public void Notes_are_refused()
        => Assert.Equal(["editor.not_allowed|note|rows[0].blocks[0].text[0]"],
            Check(Rows(Para("p", """{"t":"여기","note":"곁말"}"""))).Errors["body"]);

    [Fact]
    public void Links_are_refused()
        => Assert.Equal(["editor.not_allowed|link|rows[0].blocks[0].text[0]"],
            Check(Rows(Para("p", """{"t":"여기","href":"https://example.com/"}"""))).Errors["body"]);

    [Fact]
    public void Citations_and_references_are_refused()
    {
        var cited = D.Doc(D.Row("r0", Para("p", """{"t":"인용"},{"ref":"x1"}""")), """{"id":"x1","title":"출처"}""");
        Assert.Equal(["editor.not_allowed|cite|rows[0].blocks[0].text[1]"], Check(cited).Errors["body"]);
        var listed = D.Doc(D.Row("r0", Para("p", """{"t":"글"}""")), """{"id":"x1","title":"출처"}""");
        Assert.Equal(["editor.not_allowed|cite|refs"], Check(listed).Errors["body"]);
    }

    // ---- pictures, captions, layout, thumbnail ----------------------------------------------------------

    [Fact]
    public void Guests_put_in_no_pictures()
    {
        var r = Check(Rows(Para("p", """{"t":"사진"}"""), Image()), images: false);
        Assert.Equal(["guestbook.image|rows[1].blocks[0]"], r.Errors["body"]);
        Assert.True(Check(Hello, images: false).Ok);
    }

    [Fact]
    public void Captions_are_refused()
        => Assert.Equal(["editor.not_allowed|caption|rows[0].blocks[0].caption"],
            Check(Rows(Image(extra: ""","caption":[{"t":"우리 고양이"}]"""))).Errors["body"]);

    [Fact]
    public void Blocks_side_by_side_are_refused()
    {
        var beside = D.Doc(D.Row("r0", Para("a", """{"t":"왼쪽"}"""), Para("b", """{"t":"오른쪽"}""")));
        Assert.Equal(["editor.not_allowed|columns|rows[0]"], Check(beside).Errors["body"]);
        var widths = D.Doc("""{"id":"r0","blocks":[""" + Para("a", """{"t":"하나"}""") + """],"widths":[1]}""");
        Assert.Equal(["editor.not_allowed|columns|rows[0]"], Check(widths).Errors["body"]);
    }

    [Fact]
    public void Blocks_over_several_rows_are_refused()
    {
        var tall = D.Doc("""{"id":"r0","blocks":[""" + Image() + "," + Para("a", """{"t":"옆"}""") + """],"spans":[2,1]},"""
            + D.Row("r1", Para("b", """{"t":"아래"}""")));
        Assert.Equal(["editor.not_allowed|columns|rows[0]"], Check(tall).Errors["body"]);
        var spanned = D.Doc("""{"id":"r0","blocks":[""" + Para("a", """{"t":"하나"}""") + """],"spans":[1]}""");
        Assert.Equal(["editor.not_allowed|columns|rows[0]"], Check(spanned).Errors["body"]);
    }

    [Fact]
    public void A_chosen_thumbnail_is_refused()
    {
        var doc = """{"v":1,"rows":[""" + D.Row("r0", Image()) + """],"refs":[],"thumbnail":"img"}""";
        Assert.Equal(["editor.not_allowed|thumbnail|thumbnail"], Check(doc).Errors["body"]);
    }

    // ---- fields -----------------------------------------------------------------------------------------

    public static TheoryData<string, string, string> Fields => new()
    {
        { "title", "title", "guestbook.title" },
        { "category", "category", "guestbook.category" },
        { "tags", "tags", "guestbook.tags" },
        { "fileIds", "fileIds", "guestbook.files" },
        { "references", "references", "guestbook.references" },
        { "protection", "protection", "guestbook.protection" },
        { "lang", "lang", "guestbook.translation" },
        { "translateTo", "lang", "guestbook.translation" },
        { "unlisted", "visibility", "guestbook.visibility" },
        { "protected", "visibility", "guestbook.visibility" },
        { "text", "format", "guestbook.format" },
        { "no format", "format", "guestbook.format" },
    };

    [Theory]
    [MemberData(nameof(Fields))]
    public void Every_other_field_is_refused(string field, string key, string code)
    {
        foreach (var isRoot in new[] { true, false })
        {
            var r = field switch
            {
                "title" => Check(Hello, isRoot, title: "제목"),
                "category" => Check(Hello, isRoot, category: "notes"),
                "tags" => Check(Hello, isRoot, tags: ["태그"]),
                "fileIds" => Check(Hello, isRoot, files: [Guid.Parse(Img)]),
                "references" => Check(Hello, isRoot, refs: [new EntryReferenceInput(Title: "웹", Url: "https://example.com/")]),
                "protection" => Check(Hello, isRoot, protection: new ProtectionInput(600_000, Convert.ToBase64String(new byte[16]),
                    Convert.ToBase64String(new byte[12]), Convert.ToBase64String(new byte[48]))),
                "lang" => Check(Hello, isRoot, lang: "ko"),
                "translateTo" => Check(Hello, isRoot, translateTo: ["en"]),
                "unlisted" or "protected" => Check(Hello, isRoot, visibility: field),
                "text" => Check("안녕하세요", isRoot, format: "text"),
                _ => Check(Hello, isRoot, format: null),
            };
            Assert.False(r.Ok, field);
            Assert.Equal([code], r.Errors[key]);
        }
    }

    [Fact]
    public void A_blank_title_is_no_title()
        => Assert.True(Check(Hello, title: "  ").Ok);

    // ---- paths ------------------------------------------------------------------------------------------

    [Fact]
    public void A_restored_revision_is_checked_from_its_body()
    {
        // A revision records a document's files as well; restoring passes the body alone (RevisionEndpoints).
        var stored = Check(Rows(Para("p", """{"t":"처음"}"""), Image()));
        var content = RevisionContent.From(stored.Draft);
        Assert.Single(content.FileIds);
        Assert.True(EntryRules.TryValidate(true, content.Visibility, content.Category, content.Title, content.Body, content.Tags.ToArray(),
            null, [], null, out var restored, out var errors, null, [], content.Format, EntryKinds.Guestbook, true), Only(errors));
        Assert.Equal(stored.Draft.Body, restored.Body);

        // An old body with a heading in it (stored before the rules, or by hand) is not restored.
        var heading = """{"v":1,"rows":[{"id":"r0","blocks":[{"id":"h","type":"heading","level":2,"text":[{"t":"제목"}]}]}],"refs":[]}""";
        Assert.False(EntryRules.TryValidate(true, "public", null, null, heading, [], null, [], null, out _, out var refused,
            null, [], "doc", EntryKinds.Guestbook, true));
        Assert.Equal(["editor.not_allowed|heading|rows[0].blocks[0]"], refused["body"]);
    }

    [Fact]
    public void Posts_keep_their_rules()
    {
        var heading = Rows("""{"id":"h","type":"heading","level":2,"text":[{"t":"제목","b":true}]}""");
        Assert.True(EntryRules.TryValidate(true, null, null, "글", heading, null, null, null, null, out var post, out _, format: "doc"));
        Assert.Equal(EntryKinds.Post, post.Kind);
        // A post's comments may be documents, held to the comments' features.
        Assert.True(EntryRules.TryValidate(false, null, null, null, Hello, null, null, null, null, out var comment, out _, format: "doc"));
        Assert.Equal(EntryKinds.Post, comment.Kind);
        Assert.False(EntryRules.TryValidate(false, null, null, null, heading, null, null, null, null, out _, out var e, format: "doc"));
        Assert.Equal(["editor.not_allowed|heading|rows[0].blocks[0]"], e["body"]);
        Assert.Throws<ArgumentOutOfRangeException>(() =>
            EntryRules.TryValidate(true, null, null, "글", "본문", null, null, null, null, out _, out _, kind: "page"));
    }

    [Fact]
    public void A_picture_that_is_not_one_says_so_in_the_guestbooks_words()
    {
        var gb = Check(Rows(Image())).Draft;
        Assert.Equal("guestbook.not_image|rows[0].blocks[0].file", GuestbookEndpoints.FileError("doc.file_not_image|rows[0].blocks[0].file", gb));
        Assert.Equal("doc.file|rows[0].blocks[0].file", GuestbookEndpoints.FileError("doc.file|rows[0].blocks[0].file", gb));
        Assert.Null(GuestbookEndpoints.FileError(null, gb));
        EntryRules.TryValidate(true, null, null, "글", Rows(Image()), null, null, null, null, out var post, out _, format: "doc");
        Assert.Equal("doc.file_not_image|x", GuestbookEndpoints.FileError("doc.file_not_image|x", post));
    }

    // ---- drafts -----------------------------------------------------------------------------------------

    private static string? Draft(string json, bool @sealed = false, bool images = true) =>
        GuestbookRules.CheckDraft(JsonDocument.Parse(json).RootElement, @sealed, images);

    [Fact]
    public void A_draft_is_a_visibility_and_a_document()
    {
        Assert.Null(Draft($$$"""{"v":1,"visibility":"private","doc":{{{Hello}}}}"""));
        Assert.Null(Draft($$$"""{"v":1,"visibility":"public","doc":{{{Rows(Image())}}}}"""));
        Assert.Null(Draft("""{"v":1,"visibility":"public"}"""));
        // Half written: an empty paragraph is still a draft.
        Assert.Null(Draft($$$"""{"v":1,"doc":{{{Rows(Para("p", ""))}}}}"""));
    }

    [Theory]
    [InlineData("title", "\"제목\"", "guestbook.title")]
    [InlineData("category", "\"notes\"", "guestbook.category")]
    [InlineData("tags", "[\"태그\"]", "guestbook.tags")]
    [InlineData("tags", "[]", "guestbook.tags")]
    [InlineData("refs", "[]", "guestbook.references")]
    [InlineData("plainFiles", "[]", "guestbook.files")]
    [InlineData("encryptedFiles", "[]", "guestbook.files")]
    [InlineData("lang", "\"ko\"", "guestbook.translation")]
    [InlineData("translateTo", "[\"en\"]", "guestbook.translation")]
    [InlineData("body", "\"본문\"", "guestbook.format")]
    [InlineData("format", "\"doc\"", "guestbook.format")]
    [InlineData("visibility", "\"protected\"", "guestbook.visibility")]
    [InlineData("visibility", "\"unlisted\"", "guestbook.visibility")]
    [InlineData("thumbnail", "\"img\"", "guestbook.draft")]
    [InlineData("v", "2", "guestbook.draft")]
    public void A_draft_with_anything_else_is_refused(string key, string value, string code)
    {
        var data = new System.Text.Json.Nodes.JsonObject { ["v"] = 1, ["visibility"] = "public" };
        data[key] = System.Text.Json.Nodes.JsonNode.Parse(value);
        Assert.Equal(code, Draft(data.ToJsonString()));
    }

    [Theory]
    [MemberData(nameof(OtherBlocks))]
    public void A_draft_with_another_block_is_refused(string key, string block)
    {
        var error = Draft($$$"""{"v":1,"doc":{{{Rows(block)}}}}""");
        Assert.True(error == $"editor.not_allowed|{key}|rows[0].blocks[0]", $"{key}: {error}");
    }

    [Fact]
    public void A_draft_is_held_to_the_document_rules()
    {
        Assert.Equal("editor.not_allowed|bold|rows[0].blocks[0].text[0]", Draft($$$"""{"doc":{{{Rows(Para("p", """{"t":"굵게","b":true}"""))}}}}"""));
        Assert.Equal("guestbook.image|rows[0].blocks[0]", Draft($$$"""{"doc":{{{Rows(Image())}}}}""", images: false));
        Assert.Equal("doc.version", Draft("""{"doc":{"v":2,"rows":[]}}"""));
        Assert.Equal("guestbook.protection", Draft("""{"v":1}""", @sealed: true));
        Assert.Equal("guestbook.draft", Draft("[]"));
    }
}
