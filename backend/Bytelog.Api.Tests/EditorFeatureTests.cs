using System.Text.Json;
using System.Text.Json.Nodes;
using Bytelog.Api.Docs;
using Bytelog.Api.Editor;
using Bytelog.Api.Entries;

namespace Bytelog.Api.Tests;

/// <summary>
/// The editor's features per context (post, comment, guestbook): every key allowed and refused in every
/// context, the defaults, the admin's changes, comments as documents, and the guestbook's members-only pictures.
/// </summary>
public class EditorFeatureTests
{
    private const string Img = "01938a2e-1111-7000-8000-0000000000aa";

    private static string Image(string id = "img", string extra = "") =>
        $$$"""{"id":"{{{id}}}","type":"image","file":{"id":"{{{Img}}}","name":"cat.jpg","type":"image/jpeg","size":4,"sha256":"{{{D.Sha}}}"},"alt":"고양이"{{{extra}}}}""";

    private static string Para(string id, string runs) => $$$"""{"id":"{{{id}}}","type":"paragraph","text":[{{{runs}}}]}""";

    private static readonly string Lead = Para("p", """{"t":"앞글"}""");

    private const string Git =
        """{"kind":"git","provider":"github","host":"github.com","repo":"a/b","path":"src/x.cs","commit":"abcdef1","url":"https://github.com/a/b/blob/abcdef1/src/x.cs"}""";

    /// <summary>For each key: a document that uses it (after a paragraph of text) and where.</summary>
    public static readonly Dictionary<string, (string Doc, string Path)> Uses = new()
    {
        ["heading"] = (D.Doc(D.Row("r0", Lead) + "," + D.Row("r1", """{"id":"x","type":"heading","level":2,"text":[{"t":"제목"}]}""")), "rows[1].blocks[0]"),
        ["list"] = (D.Doc(D.Row("r0", Lead) + "," + D.Row("r1", """{"id":"x","type":"list","ordered":false,"items":[[{"t":"하나"}]]}""")), "rows[1].blocks[0]"),
        ["quote"] = (D.Doc(D.Row("r0", Lead) + "," + D.Row("r1", """{"id":"x","type":"quote","text":[{"t":"인용"}]}""")), "rows[1].blocks[0]"),
        ["divider"] = (D.Doc(D.Row("r0", Lead) + "," + D.Row("r1", """{"id":"x","type":"divider"}""")), "rows[1].blocks[0]"),
        ["code"] = (D.Doc(D.Row("r0", Lead) + "," + D.Row("r1", """{"id":"x","type":"code","language":"plaintext","code":"x"}""")), "rows[1].blocks[0]"),
        ["embed"] = (D.Doc(D.Row("r0", Lead) + "," + D.Row("r1", $$$"""{"id":"x","type":"code","language":"csharp","code":"x","lines":{"start":1,"end":1},"source":{{{Git}}}}""")), "rows[1].blocks[0]"),
        ["table"] = (D.Doc(D.Row("r0", Lead) + "," + D.Row("r1", """{"id":"x","type":"table","cells":[[{"text":[{"t":"칸"}]}]]}""")), "rows[1].blocks[0]"),
        ["math"] = (D.Doc(D.Row("r0", Lead) + "," + D.Row("r1", """{"id":"x","type":"math","tex":"e=mc^2"}""")), "rows[1].blocks[0]"),
        ["image"] = (D.Doc(D.Row("r0", Lead) + "," + D.Row("r1", Image())), "rows[1].blocks[0]"),
        ["video"] = (D.Doc(D.Row("r0", Lead) + "," + D.Row("r1", """{"id":"x","type":"video","source":{"embed":{"provider":"youtube","id":"dQw4w9WgXcQ"}}}""")), "rows[1].blocks[0]"),
        ["file"] = (D.Doc(D.Row("r0", Lead) + "," + D.Row("r1", $$$"""{"id":"x","type":"file","file":{{{D.File()}}}}""")), "rows[1].blocks[0]"),
        ["linkCard"] = (D.Doc(D.Row("r0", Lead) + "," + D.Row("r1", """{"id":"x","type":"link","url":"https://example.com/"}""")), "rows[1].blocks[0]"),
        ["bold"] = (D.Doc(D.Row("r0", Para("p", """{"t":"보통 "},{"t":"굵게","b":true}"""))), "rows[0].blocks[0].text[1]"),
        ["italic"] = (D.Doc(D.Row("r0", Para("p", """{"t":"보통 "},{"t":"기울임","i":true}"""))), "rows[0].blocks[0].text[1]"),
        ["underline"] = (D.Doc(D.Row("r0", Para("p", """{"t":"보통 "},{"t":"밑줄","u":true}"""))), "rows[0].blocks[0].text[1]"),
        ["strike"] = (D.Doc(D.Row("r0", Para("p", """{"t":"보통 "},{"t":"취소","s":true}"""))), "rows[0].blocks[0].text[1]"),
        ["inlineCode"] = (D.Doc(D.Row("r0", Para("p", """{"t":"보통 "},{"t":"npm i","code":true}"""))), "rows[0].blocks[0].text[1]"),
        ["link"] = (D.Doc(D.Row("r0", Para("p", """{"t":"보통 "},{"t":"여기","href":"https://example.com/"}"""))), "rows[0].blocks[0].text[1]"),
        ["cite"] = (D.Doc(D.Row("r0", Para("p", """{"t":"인용 "},{"ref":"x1"}""")), """{"id":"x1","title":"출처"}"""), "rows[0].blocks[0].text[1]"),
        ["note"] = (D.Doc(D.Row("r0", Para("p", """{"t":"보통 "},{"t":"여기","note":"곁말"}"""))), "rows[0].blocks[0].text[1]"),
        ["columns"] = (D.Doc(D.Row("r0", Para("a", """{"t":"왼쪽"}"""), Para("b", """{"t":"오른쪽"}"""))), "rows[0]"),
        ["caption"] = (D.Doc(D.Row("r0", Lead) + "," + D.Row("r1", Image(extra: ""","caption":[{"t":"우리 고양이"}]"""))), "rows[1].blocks[0].caption"),
        ["plugin:callout"] = (D.Doc(D.Row("r0", Lead) + "," + D.Row("r1",
            """{"id":"x","type":"plugin","plugin":"callout","block":"box","v":1,"data":{"tone":"info"},"fallback":"상자"}""")), "rows[1].blocks[0]"),
    };

    public static IEnumerable<object[]> EveryKeyInEveryContext() =>
        from c in EditorContexts.All from k in Uses.Keys select new object[] { c, k };

    /// <summary>A policy where <paramref name="context"/> has everything, or everything but <paramref name="without"/>.</summary>
    private static EditorPolicy Everything(string context, string? without = null)
    {
        var contexts = EditorContexts.All.ToDictionary(c => c, c => c == context
            ? (IReadOnlyList<string>)EditorFeatureKeys.Builtin.Where(k => k != without).ToList()
            : [], StringComparer.Ordinal);
        var plugins = new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal)
        {
            ["callout"] = without == "plugin:callout" ? [] : [context],
        };
        return new EditorPolicy(contexts, plugins);
    }

    /// <summary>A document stored in a context, as the endpoints check it.</summary>
    private static (bool Ok, EntryDraft Draft, Dictionary<string, string[]> Errors) Store(
        string context, string body, EditorPolicy? policy, bool images = true, bool isRoot = true)
    {
        var (root, kind, title) = context switch
        {
            EditorContexts.Post => (true, EntryKinds.Post, "제목"),
            EditorContexts.Comment => (false, EntryKinds.Post, null),
            _ => (isRoot, EntryKinds.Guestbook, null),
        };
        var ok = EntryRules.TryValidate(root, "public", null, title, body, null, null, null, null, out var d, out var e,
            format: "doc", kind: kind, allowImages: images, editor: policy);
        return (ok, d, e);
    }

    private static string Errors(Dictionary<string, string[]> e) => string.Join(" ", e.Select(kv => $"{kv.Key}:{string.Join(",", kv.Value)}"));

    // ---- every key, every context ------------------------------------------------------------------

    [Theory]
    [MemberData(nameof(EveryKeyInEveryContext))]
    public void A_key_is_allowed_where_it_is_switched_on(string context, string key)
    {
        var r = Store(context, Uses[key].Doc, Everything(context));
        Assert.True(r.Ok, $"{context}/{key}: {Errors(r.Errors)}");
    }

    [Theory]
    [MemberData(nameof(EveryKeyInEveryContext))]
    public void A_key_is_refused_where_it_is_switched_off(string context, string key)
    {
        var (doc, path) = Uses[key];
        var r = Store(context, doc, Everything(context, without: key));
        Assert.False(r.Ok, $"{context}/{key}");
        Assert.Equal([$"editor.not_allowed|{key}|{path}"], r.Errors["body"]);
    }

    [Fact]
    public void The_key_list_is_the_contracts_in_its_order()
    {
        Assert.Equal(
            ["heading", "list", "quote", "divider", "code", "embed", "table", "math", "image", "video", "file", "linkCard",
             "bold", "italic", "underline", "strike", "inlineCode", "link", "cite", "note", "columns", "caption"],
            EditorFeatureKeys.Builtin);
        Assert.Equal(EditorFeatureKeys.Builtin.Count + 1, Uses.Count);
    }

    [Fact]
    public void Paragraphs_line_breaks_and_text_need_no_key()
    {
        var plain = D.Doc(D.Row("r0", Para("p", """{"t":"첫 줄"},{"br":true},{"t":"둘째 줄"}""")));
        var nothing = new EditorPolicy(EditorContexts.All.ToDictionary(c => c, _ => (IReadOnlyList<string>)[]),
            new Dictionary<string, IReadOnlyList<string>>());
        foreach (var c in EditorContexts.All) Assert.True(Store(c, plain, nothing).Ok, c);
    }

    [Fact]
    public void A_git_embed_is_its_own_key_and_a_plain_code_block_is_code()
    {
        var policy = Everything(EditorContexts.Comment, without: "code");
        Assert.True(Store(EditorContexts.Comment, Uses["embed"].Doc, policy).Ok);
        Assert.Equal(["editor.not_allowed|code|rows[1].blocks[0]"], Store(EditorContexts.Comment, Uses["code"].Doc, policy).Errors["body"]);
    }

    [Fact]
    public void Text_is_checked_in_list_items_table_cells_and_captions()
    {
        var policy = Everything(EditorContexts.Post, without: "bold");
        var list = D.Doc(D.Row("r0", """{"id":"l","type":"list","ordered":true,"items":[[{"t":"하나"}],[{"t":"둘","b":true}]]}"""));
        Assert.Equal(["editor.not_allowed|bold|rows[0].blocks[0].items[1][0]"], Store(EditorContexts.Post, list, policy).Errors["body"]);
        var table = D.Doc(D.Row("r0", Lead) + "," + D.Row("r1",
            """{"id":"t","type":"table","cells":[[{"text":[{"t":"a"}]},{"text":[{"t":"b","b":true}]}]]}"""));
        Assert.Equal(["editor.not_allowed|bold|rows[1].blocks[0].cells[0][1].text[0]"], Store(EditorContexts.Post, table, policy).Errors["body"]);
        var caption = D.Doc(D.Row("r0", Image(extra: ""","caption":[{"t":"보통 "},{"t":"굵게","b":true}]""")));
        Assert.Equal(["editor.not_allowed|bold|rows[0].blocks[0].caption[1]"], Store(EditorContexts.Post, caption, policy).Errors["body"]);
    }

    [Fact]
    public void A_reference_list_alone_needs_cite()
    {
        var listed = D.Doc(D.Row("r0", Lead), """{"id":"x1","title":"출처"}""");
        Assert.Equal(["editor.not_allowed|cite|refs"],
            Store(EditorContexts.Comment, listed, Everything(EditorContexts.Comment, without: "cite")).Errors["body"]);
    }

    [Fact]
    public void Widths_or_spans_are_columns_even_on_one_block()
    {
        var widths = D.Doc("""{"id":"r0","blocks":[""" + Lead + """],"widths":[1]}""");
        var policy = Everything(EditorContexts.Post, without: "columns");
        Assert.Equal(["editor.not_allowed|columns|rows[0]"], Store(EditorContexts.Post, widths, policy).Errors["body"]);
        var spans = D.Doc("""{"id":"r0","blocks":[""" + Lead + """],"spans":[1]}""");
        Assert.Equal(["editor.not_allowed|columns|rows[0]"], Store(EditorContexts.Post, spans, policy).Errors["body"]);
    }

    [Fact]
    public void The_first_problem_in_reading_order_is_the_one_reported()
    {
        var doc = D.Doc(D.Row("r0", Para("p", """{"t":"a","i":true}""")) + "," + D.Row("r1", """{"id":"h","type":"heading","level":2,"text":[{"t":"b"}]}"""));
        Assert.Equal(["editor.not_allowed|italic|rows[0].blocks[0].text[0]"], Store(EditorContexts.Comment, doc, null).Errors["body"]);
    }

    [Fact]
    public void A_thumbnail_is_a_posts_alone()
    {
        var doc = """{"v":1,"rows":[""" + D.Row("r0", Image()) + """],"refs":[],"thumbnail":"img"}""";
        Assert.True(Store(EditorContexts.Post, doc, null).Ok);
        Assert.Equal(["editor.not_allowed|thumbnail|thumbnail"], Store(EditorContexts.Comment, doc, Everything(EditorContexts.Comment)).Errors["body"]);
        Assert.Equal(["editor.not_allowed|thumbnail|thumbnail"], Store(EditorContexts.Guestbook, doc, Everything(EditorContexts.Guestbook)).Errors["body"]);
    }

    // ---- defaults ------------------------------------------------------------------------------------

    [Fact]
    public void By_default_posts_have_everything_and_comments_and_the_guestbook_pictures()
    {
        var p = EditorPolicy.Default;
        Assert.Equal(EditorFeatureKeys.Builtin, p.BuiltinFor(EditorContexts.Post));
        Assert.Equal(["image"], p.BuiltinFor(EditorContexts.Comment));
        Assert.Equal(["image"], p.BuiltinFor(EditorContexts.Guestbook));
        Assert.Equal(["post"], p.PluginContexts("callout"));
        Assert.True(p.Allows("post", "plugin:anything"));
        Assert.False(p.Allows("comment", "plugin:anything"));
        Assert.Equal(p.ToJson().ToJsonString(), EditorPolicy.Read(null).ToJson().ToJsonString());
    }

    [Theory]
    [MemberData(nameof(EveryKeyInEveryContext))]
    public void Without_a_policy_the_defaults_apply(string context, string key)
    {
        var allowed = context == EditorContexts.Post || key == "image";
        var r = Store(context, Uses[key].Doc, policy: null);
        Assert.True(r.Ok == allowed, $"{context}/{key}: {Errors(r.Errors)}");
        if (!allowed) Assert.Equal([$"editor.not_allowed|{key}|{Uses[key].Path}"], r.Errors["body"]);
    }

    [Fact]
    public void What_is_stored_is_read_forgivingly()
    {
        var stored = JsonNode.Parse("""
            { "contexts": { "comment": ["note", "image", "bogus", "image", 3], "nowhere": ["bold"] },
              "plugins": { "callout": ["guestbook", "comment", "elsewhere"], "Bad Id": ["post"], "chart": "post" } }
            """);
        var p = EditorPolicy.Read(stored);
        Assert.Equal(EditorFeatureKeys.Builtin, p.BuiltinFor("post"));   // left out: its default
        Assert.Equal(["image", "note"], p.BuiltinFor("comment"));        // display order, once each, known keys only
        Assert.Equal(["image"], p.BuiltinFor("guestbook"));
        Assert.Equal(["comment", "guestbook"], p.PluginContexts("callout"));
        Assert.Equal(["post"], p.PluginContexts("chart"));
        Assert.Single(p.Plugins);

        var again = EditorPolicy.Read(JsonNode.Parse(p.ToJson().ToJsonString()));
        Assert.Equal(p.ToJson().ToJsonString(), again.ToJson().ToJsonString());
        Assert.Equal("""{"contexts":{"post":""", p.ToJson().ToJsonString()[..20]);
        Assert.NotNull(p.ToJson()["plugins"]!["callout"]);
    }

    [Fact]
    public void A_plugin_no_longer_installed_falls_back_to_the_default()
    {
        var p = EditorPolicy.Read(JsonNode.Parse("""{"plugins":{"callout":["comment"],"gone":["comment"]}}"""))
            .OnlyPlugins(["callout"]);
        Assert.Equal(["comment"], p.PluginContexts("callout"));
        Assert.Equal(["post"], p.PluginContexts("gone"));
    }

    [Fact]
    public void A_plugins_blocks_go_where_its_contexts_say()
    {
        var p = EditorPolicy.Read(JsonNode.Parse("""{"plugins":{"callout":["comment"]}}"""));
        var (doc, path) = Uses["plugin:callout"];
        Assert.True(Store(EditorContexts.Comment, doc, p).Ok);
        Assert.Equal([$"editor.not_allowed|plugin:callout|{path}"], Store(EditorContexts.Post, doc, p).Errors["body"]);
        // Another plugin keeps the default: posts only.
        var other = doc.Replace("\"callout\"", "\"chart\"");
        Assert.True(Store(EditorContexts.Post, other, p).Ok);
        Assert.Equal([$"editor.not_allowed|plugin:chart|{path}"], Store(EditorContexts.Guestbook, other, p).Errors["body"]);
    }

    // ---- the admin's changes -------------------------------------------------------------------------

    private static (bool Ok, EditorPolicy Next, Dictionary<string, string[]> Errors) Apply(
        string json, EditorPolicy? current = null, string[]? installed = null)
    {
        var input = JsonSerializer.Deserialize<EditorFeaturesInput>(json, new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
        var ok = EditorPolicy.TryApply(current ?? EditorPolicy.Default, input.Contexts, input.PluginContexts,
            installed ?? ["callout", "chart"], out var next, out var errors);
        return (ok, next, errors);
    }

    [Fact]
    public void An_admin_change_is_kept_in_order_and_once()
    {
        var r = Apply("""
            { "contexts": { "comment": ["note", "image", "bold", "image"], "guestbook": [] },
              "pluginContexts": { "callout": ["guestbook", "post", "post"] } }
            """);
        Assert.True(r.Ok, Errors(r.Errors));
        Assert.Equal(["image", "bold", "note"], r.Next.BuiltinFor("comment"));
        Assert.Empty(r.Next.BuiltinFor("guestbook"));
        Assert.Equal(EditorFeatureKeys.Builtin, r.Next.BuiltinFor("post"));   // left out: as it was
        Assert.Equal(["post", "guestbook"], r.Next.PluginContexts("callout"));
        Assert.Equal(["post"], r.Next.PluginContexts("chart"));

        // A later change leaves what it does not name.
        var later = Apply("""{ "contexts": { "post": ["heading"] } }""", r.Next);
        Assert.True(later.Ok);
        Assert.Equal(["heading"], later.Next.BuiltinFor("post"));
        Assert.Equal(["image", "bold", "note"], later.Next.BuiltinFor("comment"));
        Assert.Equal(["post", "guestbook"], later.Next.PluginContexts("callout"));
    }

    [Theory]
    [InlineData("""{ "contexts": { "comment": ["image", "sparkles"] } }""", "contexts", "editor.feature_invalid|sparkles")]
    [InlineData("""{ "contexts": { "comment": ["plugin:callout"] } }""", "contexts", "editor.feature_invalid|plugin:callout")]
    [InlineData("""{ "contexts": { "comment": ["thumbnail"] } }""", "contexts", "editor.feature_invalid|thumbnail")]
    [InlineData("""{ "contexts": { "Bold": ["image"] } }""", "contexts", "editor.context_invalid|Bold")]
    [InlineData("""{ "contexts": { "page": [] } }""", "contexts", "editor.context_invalid|page")]
    [InlineData("""{ "pluginContexts": { "missing": ["post"] } }""", "pluginContexts", "editor.plugin_invalid|missing")]
    [InlineData("""{ "pluginContexts": { "callout": ["post", "sidebar"] } }""", "pluginContexts", "editor.context_invalid|sidebar")]
    public void An_admin_change_with_anything_unknown_is_refused(string json, string field, string code)
    {
        var r = Apply(json);
        Assert.False(r.Ok);
        Assert.Equal([code], r.Errors[field]);
        Assert.Same(EditorPolicy.Default, r.Next);
    }

    [Fact]
    public void Every_problem_is_named()
    {
        var r = Apply("""{ "contexts": { "page": [], "post": ["x", "y"] }, "pluginContexts": { "gone": [] } }""");
        Assert.Equal(["editor.context_invalid|page", "editor.feature_invalid|x", "editor.feature_invalid|y"], r.Errors["contexts"]);
        Assert.Equal(["editor.plugin_invalid|gone"], r.Errors["pluginContexts"]);
    }

    [Fact]
    public void Settings_of_plugins_no_longer_installed_are_dropped_on_save()
    {
        var current = EditorPolicy.Read(JsonNode.Parse("""{"plugins":{"gone":["comment"],"callout":["guestbook"]}}"""));
        var r = Apply("{}", current, installed: ["callout"]);
        Assert.True(r.Ok);
        Assert.Equal(["callout"], r.Next.Plugins.Keys);
    }

    [Fact]
    public void The_api_shapes_are_the_contracts()
    {
        var web = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        var dto = new EditorFeaturesDto(EditorFeatureKeys.Builtin, [new EditorPluginDto("callout", "Callout", true)],
            new EditorContextsDto(["heading"], ["image"], []),
            new Dictionary<string, IReadOnlyList<string>> { ["callout"] = ["post"] });
        var json = JsonNode.Parse(JsonSerializer.Serialize(dto, web))!.AsObject();
        Assert.Equal(["builtin", "plugins", "contexts", "pluginContexts"], json.Select(p => p.Key));
        Assert.Equal("""{"id":"callout","name":"Callout","enabled":true}""", json["plugins"]![0]!.ToJsonString());
        Assert.Equal("""{"post":["heading"],"comment":["image"],"guestbook":[]}""", json["contexts"]!.ToJsonString());
        Assert.Equal("""{"callout":["post"]}""", json["pluginContexts"]!.ToJsonString());
    }

    // ---- comments as documents ------------------------------------------------------------------------

    [Fact]
    public void A_comment_may_be_a_document()
    {
        var doc = D.Doc(D.Row("r0", Para("p", """{"t":"좋은 글이네요"}""")) + "," + D.Row("r1", Image()));
        var r = Store(EditorContexts.Comment, doc, null);
        Assert.True(r.Ok, Errors(r.Errors));
        Assert.True(r.Draft.IsDoc);
        Assert.Equal(EntryKinds.Post, r.Draft.Kind);
        Assert.Contains("좋은 글이네요", r.Draft.BodyText);
        Assert.Equal([Guid.Parse(Img)], r.Draft.FileIds);   // its files are the ones it shows
    }

    [Fact]
    public void A_comment_document_keeps_the_comment_rules()
    {
        var doc = D.Doc(D.Row("r0", Para("p", """{"t":"댓글"}""")));
        // A title is optional; tags and a category are not a comment's.
        Assert.True(EntryRules.TryValidate(false, "public", null, "한마디", doc, null, null, null, null, out var titled, out _, format: "doc"));
        Assert.Equal("한마디", titled.Title);
        Assert.False(EntryRules.TryValidate(false, "public", null, null, doc, ["태그"], null, null, null, out _, out var e, format: "doc"));
        Assert.Equal(["reply.no_tags"], e["tags"]);
        Assert.False(EntryRules.TryValidate(false, "public", "notes", null, doc, null, null, null, null, out _, out e, format: "doc"));
        Assert.Equal(["reply.no_category"], e["category"]);
        Assert.False(EntryRules.TryValidate(false, "unlisted", null, null, doc, null, null, null, null, out _, out e, format: "doc"));
        Assert.Equal(["reply.visibility"], e["visibility"]);
        Assert.Equal(["doc.empty"], Store(EditorContexts.Comment, D.Doc(D.Row("r0", Para("p", ""))), null).Errors["body"]);
    }

    [Fact]
    public void A_protected_comment_document_is_ciphertext_the_server_does_not_read()
    {
        var protection = new ProtectionInput(600_000, Convert.ToBase64String(new byte[16]), Convert.ToBase64String(new byte[12]),
            Convert.ToBase64String(new byte[48]));
        // Whatever the ciphertext holds, the server only sees that there is one.
        Assert.True(EntryRules.TryValidate(false, "public", null, null, null, null, null, null, protection, out var d, out var e,
            format: "doc", editor: new EditorPolicy(EditorContexts.All.ToDictionary(c => c, _ => (IReadOnlyList<string>)[]),
                new Dictionary<string, IReadOnlyList<string>>())), Errors(e));
        Assert.True(d.IsDoc && d.Encrypted);
        // A plain body beside it is refused, as for posts.
        Assert.False(EntryRules.TryValidate(false, "public", null, null, D.Doc(D.Row("r0", Lead)), null, null, null, protection,
            out _, out e, format: "doc"));
        Assert.Equal(["protection.invalid"], e["body"]);
    }

    // ---- members-only pictures ------------------------------------------------------------------------

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void Guests_put_no_pictures_in_the_guestbook(bool isRoot)
    {
        var r = Store(EditorContexts.Guestbook, Uses["image"].Doc, null, images: false, isRoot: isRoot);
        Assert.Equal(["guestbook.image|rows[1].blocks[0]"], r.Errors["body"]);
        Assert.True(Store(EditorContexts.Guestbook, Uses["image"].Doc, null, images: true, isRoot: isRoot).Ok);
        // Where pictures are off altogether, that is what is said.
        var off = Store(EditorContexts.Guestbook, Uses["image"].Doc, Everything(EditorContexts.Guestbook, without: "image"), images: false);
        Assert.Equal(["editor.not_allowed|image|rows[1].blocks[0]"], off.Errors["body"]);
    }

    [Fact]
    public void Guests_put_no_pictures_in_comments()
    {
        Assert.Equal(["editor.not_allowed|image|rows[1].blocks[0]"],
            Store(EditorContexts.Comment, Uses["image"].Doc, null, images: false).Errors["body"]);
        Assert.True(Store(EditorContexts.Comment, D.Doc(D.Row("r0", Lead)), null, images: false).Ok);
    }

    // ---- drafts ----------------------------------------------------------------------------------------

    [Fact]
    public void A_guestbook_draft_is_held_to_the_guestbooks_features()
    {
        var data = JsonDocument.Parse($$$"""{"v":1,"doc":{{{Uses["heading"].Doc}}}}""").RootElement;
        Assert.Equal("editor.not_allowed|heading|rows[1].blocks[0]", GuestbookRules.CheckDraft(data, false, true));
        Assert.Null(GuestbookRules.CheckDraft(data, false, true, Everything(EditorContexts.Guestbook)));
        var picture = JsonDocument.Parse($$$"""{"v":1,"doc":{{{Uses["image"].Doc}}}}""").RootElement;
        Assert.Equal("guestbook.image|rows[1].blocks[0]", GuestbookRules.CheckDraft(picture, false, false, Everything(EditorContexts.Guestbook)));
    }

    [Fact]
    public void Contexts_follow_the_thread()
    {
        Assert.Equal("post", EditorContexts.Of(true, EntryKinds.Post));
        Assert.Equal("comment", EditorContexts.Of(false, EntryKinds.Post));
        Assert.Equal("guestbook", EditorContexts.Of(true, EntryKinds.Guestbook));
        Assert.Equal("guestbook", EditorContexts.Of(false, EntryKinds.Guestbook));
    }

    [Fact]
    public void The_check_works_on_validated_documents()
    {
        Assert.True(DocRules.TryValidate(D.Full(), out var full, out var error), error);
        Assert.Null(EditorDocCheck.Check(full.Root, EditorContexts.Post, EditorPolicy.Default));
        Assert.Equal("editor.not_allowed|heading|rows[0].blocks[0]", EditorDocCheck.Check(full.Root, EditorContexts.Comment, EditorPolicy.Default));
    }
}

/// <summary>
/// The policy in site_settings: saved, read back, and a removed plugin's settings dropped. Against a real
/// PostgreSQL given as BYTELOG_TEST_PG (see <see cref="BackupRoundTripTests"/>); without it this returns at once.
/// </summary>
public class EditorFeatureStoreTests
{
    private static readonly string? Server = Environment.GetEnvironmentVariable("BYTELOG_TEST_PG");

    [Fact]
    public async Task Saved_read_back_and_forgotten_with_its_plugin()
    {
        if (Server is null) return;
        var db = "bytelog_test_" + Guid.NewGuid().ToString("N")[..10];
        await using (var conn = new Npgsql.NpgsqlConnection(Server)) await Dapper.SqlMapper.ExecuteAsync(conn, $"CREATE DATABASE \"{db}\"");
        var data = Npgsql.NpgsqlDataSource.Create(new Npgsql.NpgsqlConnectionStringBuilder(Server) { Database = db }.ConnectionString);
        try
        {
            await new Data.DatabaseMigrator(data, Microsoft.Extensions.Logging.Abstractions.NullLogger<Data.DatabaseMigrator>.Instance).MigrateAsync();
            var config = new Microsoft.Extensions.Configuration.ConfigurationBuilder().Build();
            var extensions = new Extensions.ExtensionStore(data, TimeProvider.System, config);
            var store = new EditorFeatureStore(data, TimeProvider.System, extensions);

            Assert.Equal(EditorPolicy.Default.ToJson().ToJsonString(), (await store.StoredAsync()).ToJson().ToJsonString());

            var policy = EditorPolicy.Read(JsonNode.Parse("""{"contexts":{"comment":["bold","image"]},"plugins":{"callout":["comment"],"chart":["post"]}}"""));
            await store.SaveAsync(policy);
            var fresh = new EditorFeatureStore(data, TimeProvider.System, extensions);
            Assert.Equal(policy.ToJson().ToJsonString(), (await fresh.StoredAsync()).ToJson().ToJsonString());
            // Neither plugin is installed: documents are held to the default for them.
            Assert.Equal(["post"], (await fresh.GetAsync()).PluginContexts("callout"));

            await fresh.ForgetPluginAsync("callout");
            var after = await fresh.StoredAsync();
            Assert.False(after.Plugins.ContainsKey("callout"));
            Assert.Equal(["post"], after.PluginContexts("chart"));
            Assert.Equal(["image", "bold"], after.BuiltinFor("comment"));
        }
        finally
        {
            await data.DisposeAsync();
            Npgsql.NpgsqlConnection.ClearAllPools();
            await using var conn = new Npgsql.NpgsqlConnection(Server);
            await Dapper.SqlMapper.ExecuteAsync(conn, $"DROP DATABASE IF EXISTS \"{db}\" WITH (FORCE)");
        }
    }
}
