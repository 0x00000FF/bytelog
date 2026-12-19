using System.Text.Json;
using Bytelog.Api.Entries;
using Bytelog.Api.Langpacks;
using Bytelog.Api.Translation;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace Bytelog.Api.Tests;

public class LangCodeTests
{
    [Theory]
    [InlineData("fr", "fr")]
    [InlineData("FR", "fr")]
    [InlineData(" de ", "de")]
    [InlineData("zh_hant", "zh-Hant")]
    [InlineData("ZH-HANT-tw", "zh-Hant-TW")]
    [InlineData("es-419", "es-419")]
    [InlineData("sr-latn-rs", "sr-Latn-RS")]
    [InlineData("ar", "ar")]
    [InlineData("ca-ES-valencia", "ca-ES-valencia")]
    public void Codes_are_put_in_canonical_case(string raw, string expected)
    {
        Assert.True(LangCode.TryNormalize(raw, out var code, out var error), error);
        Assert.Equal(expected, code);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("f")]
    [InlineData("french")]
    [InlineData("fr-")]
    [InlineData("-fr")]
    [InlineData("fr--CA")]
    [InlineData("fr-CA-x-private")]   // private use
    [InlineData("en-a-bbb")]          // extensions
    [InlineData("fr-Latn-Latn")]
    [InlineData("12")]
    [InlineData("fr/../ko")]
    [InlineData("fr<b>")]
    [InlineData("xx")]                // no such language
    [InlineData("de-variant1-variant1")]
    public void Codes_that_are_not_taken(string? raw)
    {
        Assert.False(LangCode.TryNormalize(raw, out _, out var error));
        Assert.Equal("langpack.code_invalid", error);
    }

    [Theory]
    [InlineData("und")]
    [InlineData("mul")]
    [InlineData("zxx")]
    [InlineData("qaa")]
    [InlineData("qtz")]
    [InlineData("me")]                // the site's /me pages
    [InlineData("ME")]
    public void Reserved_codes_are_refused(string raw)
    {
        Assert.False(LangCode.TryNormalize(raw, out _, out var error));
        Assert.Equal("langpack.code_reserved", error);
    }

    [Theory]
    [InlineData("ar", "rtl")]
    [InlineData("he", "rtl")]
    [InlineData("fa", "rtl")]
    [InlineData("ur", "rtl")]
    [InlineData("ar-EG", "rtl")]
    [InlineData("az-Arab", "rtl")]
    [InlineData("fr", "ltr")]
    [InlineData("zh-Hant", "ltr")]
    [InlineData("ko", "ltr")]
    [InlineData("pa-Arab", "rtl")]
    [InlineData("ku-Latn", "ltr")]
    public void Direction_follows_the_script(string code, string dir) => Assert.Equal(dir, LangCode.Direction(code));

    [Fact]
    public void Prompts_name_languages_in_English()
    {
        Assert.Equal("Korean", LangCode.EnglishName("ko"));
        Assert.Equal("English", LangCode.EnglishName("en"));
        Assert.Equal("Japanese", LangCode.EnglishName("ja"));
        Assert.Equal("French", LangCode.EnglishName("fr"));
        Assert.StartsWith("Chinese", LangCode.EnglishName("zh-Hant"));
        Assert.Equal("Arabic", LangCode.EnglishName("ar"));
        Assert.Equal("French", TranslationRules.LanguageName("fr"));
    }
}

public class LangpackRulesTests
{
    private static string K(params string[] path) => LangpackRules.KeyOf(path);

    private static Dictionary<string, string> Flat(string json)
    {
        using var doc = JsonDocument.Parse(json);
        Assert.True(LangpackRules.TryFlatten(doc.RootElement, out var texts, []));
        return texts;
    }

    [Theory]
    [InlineData("{0}자 이하", "{0} characters at most", false, true)]
    [InlineData("{0}자 이하", "at most", false, false)]
    [InlineData("{a} and {b}", "{b} y {a}", false, true)]
    [InlineData("{a}", "{a} {c}", false, false)]
    [InlineData("{lang}에서 번역됨", "Traduit de {langue}", false, false)]
    [InlineData("no placeholders", "{ not one } {}", false, true)]
    [InlineData("{n} replies", "1 reply", true, true)]   // a plural form may leave out {n}
    [InlineData("{n} replies", "1 reply", false, false)]
    [InlineData("{n} of {total}", "{n}", true, false)]
    public void Placeholders_must_match_the_reference(string reference, string value, bool pluralForm, bool ok) =>
        Assert.Equal(ok, LangpackRules.PlaceholdersMatch(reference, value, pluralForm));

    [Fact]
    public void Nested_texts_flatten_with_keys_that_keep_dots()
    {
        var texts = Flat("""{"common":{"save":"S"},"errors":{"entry.title_too_long":"T {0}"},"f":{"#DIV/0!":"D"},"x":null}""");
        Assert.Equal(["S", "T {0}", "D"], texts.Values);
        Assert.Equal(["errors", "entry.title_too_long"], LangpackRules.PathOf(texts.Keys.ElementAt(1)));
        var back = LangpackRules.Unflatten(texts);
        Assert.Equal("T {0}", back["errors"]!["entry.title_too_long"]!.GetValue<string>());
    }

    [Fact]
    public void Values_that_are_not_text_are_issues_and_bad_trees_are_refused()
    {
        using var doc = JsonDocument.Parse("""{"a":{"b":1,"c":[1],"d":true,"e":"ok"}}""");
        var issues = new List<LangpackIssue>();
        Assert.True(LangpackRules.TryFlatten(doc.RootElement, out var texts, issues));
        Assert.Single(texts);
        Assert.Equal(["b", "c", "d"], issues.Select(i => i.Key[^1]));
        Assert.All(issues, i => Assert.Equal("type", i.Code));

        using var arr = JsonDocument.Parse("[1]");
        Assert.False(LangpackRules.TryFlatten(arr.RootElement, out _, []));
        var deep = string.Concat(Enumerable.Repeat("{\"a\":", 12)) + "\"x\"" + new string('}', 12);
        using var tooDeep = JsonDocument.Parse(deep);
        Assert.False(LangpackRules.TryFlatten(tooDeep.RootElement, out _, []));
        var many = "{" + string.Join(",", Enumerable.Range(0, LangpackRules.MaxKeys + 1).Select(i => $"\"k{i}\":\"v\"")) + "}";
        using var tooMany = JsonDocument.Parse(many);
        Assert.False(LangpackRules.TryFlatten(tooMany.RootElement, out _, []));
    }

    [Fact]
    public void Validation_keeps_clean_texts_and_reports_the_rest()
    {
        var known = new HashSet<string> { K("a", "save"), K("a", "long"), K("a", "count"), K("a", "html"), K("a", "empty"), K("a", "ctl") };
        var reference = new Dictionary<string, string> { [K("a", "save")] = "Save", [K("a", "count")] = "{n} items" };
        var texts = new Dictionary<string, string>
        {
            [K("a", "save")] = "  Enregistrer\u202E ",
            [K("a", "long")] = new string('x', LangpackRules.MaxTextLength + 1),
            [K("a", "count")] = "articles",
            [K("a", "html")] = "<img src=x onerror=alert(1)>",
            [K("a", "empty")] = "   ",
            [K("a", "ctl")] = "a\u0000b\nc",
            [K("a", "nope")] = "x",
        };
        var (clean, issues) = LangpackRules.Validate(texts, known, reference, new HashSet<string>());
        Assert.Equal("Enregistrer", clean[K("a", "save")]);
        Assert.Equal("ab c", clean[K("a", "ctl")]);
        Assert.False(clean.ContainsKey(K("a", "empty")));
        Assert.Equal(2, clean.Count);
        var codes = issues.ToDictionary(i => i.Key[^1], i => i.Code);
        Assert.Equal("too_long", codes["long"]);
        Assert.Equal("placeholders", codes["count"]);
        Assert.Equal("markup", codes["html"]);
        Assert.Equal("unknown", codes["nope"]);
        // A less-than sign that starts no tag is text.
        Assert.False(LangpackRules.LooksLikeMarkup("a < b, 3<4"));
    }

    [Fact]
    public void Plural_forms_come_whole_from_one_layer()
    {
        var plural = new HashSet<string> { K("e", "replies") };
        var fr = new Dictionary<string, string> { [K("e", "replies", "other")] = "{n} réponses", [K("c", "save")] = "Enregistrer" };
        var en = new Dictionary<string, string>
        {
            [K("e", "replies", "other")] = "{n} replies", [K("e", "replies", "one")] = "1 reply",
            [K("c", "save")] = "Save", [K("c", "cancel")] = "Cancel",
        };
        var ko = new Dictionary<string, string> { [K("e", "replies", "other")] = "댓글 {n}개", [K("c", "save")] = "저장", [K("c", "cancel")] = "취소", [K("c", "only")] = "한국어만" };
        var merged = LangpackRules.Merge([fr, en, ko], plural);
        Assert.Equal("{n} réponses", merged[K("e", "replies", "other")]);
        Assert.False(merged.ContainsKey(K("e", "replies", "one")));   // not English's "1 reply" next to French
        Assert.Equal("Enregistrer", merged[K("c", "save")]);
        Assert.Equal("Cancel", merged[K("c", "cancel")]);
        Assert.Equal("한국어만", merged[K("c", "only")]);
        Assert.Equal(new HashSet<string> { K("e", "replies") }, LangpackRules.PluralParents(en.Keys.Concat(ko.Keys)));
    }

    [Fact]
    public void Completeness_counts_what_the_reference_has_but_optional_plural_forms()
    {
        var plural = new HashSet<string> { K("e", "r") };
        var reference = new Dictionary<string, string> { [K("a")] = "A", [K("b")] = "B", [K("e", "r", "other")] = "{n}", [K("e", "r", "one")] = "1" };
        var keys = reference.Keys.ToList();
        Assert.Equal((1, 3), LangpackRules.Completeness(keys, new Dictionary<string, string> { [K("a")] = "x", [K("e", "r", "one")] = "y" }, reference, plural));
    }
}

public class LangpackCatalogTests
{
    private static readonly LangpackCatalog Catalog = LangpackCatalog.Builtin;
    private static string K(params string[] path) => LangpackRules.KeyOf(path);

    private static Langpack Pack(string code, string baseCode, Dictionary<string, string> texts, bool builtin = false) =>
        new(code, code, baseCode, builtin, true, texts, DateTimeOffset.UnixEpoch);

    [Fact]
    public void The_built_in_packs_are_embedded()
    {
        Assert.Contains(K("common", "save"), Catalog.Known);
        Assert.Contains(K("errors", "entry.title_too_long"), Catalog.Known);
        Assert.Equal("저장", Catalog.Texts("ko")[K("common", "save")]);
        Assert.Equal("Save", Catalog.Texts("en")[K("common", "save")]);
        Assert.NotEmpty(Catalog.Plural);
        Assert.True(Catalog.Keys.Count >= Catalog.Texts("ko").Count);
    }

    [Fact]
    public void A_pack_falls_back_to_its_base_then_Korean_and_built_in_changes_show_through()
    {
        var changes = new Dictionary<string, IReadOnlyDictionary<string, string>>
        {
            ["en"] = new Dictionary<string, string> { [K("common", "cancel")] = "Never mind" },
        };
        IReadOnlyDictionary<string, string> ChangesOf(string c) => changes.GetValueOrDefault(c) ?? new Dictionary<string, string>();
        var fr = Pack("fr", "en", new() { [K("common", "save")] = "Enregistrer" });
        var shown = Catalog.Effective(fr, ChangesOf);
        Assert.Equal("Enregistrer", shown[K("common", "save")]);
        Assert.Equal("Never mind", shown[K("common", "cancel")]);
        Assert.Equal("Close", shown[K("common", "close")]);
        Assert.All(Catalog.Texts("ko").Keys, k => Assert.True(shown.ContainsKey(k) || Catalog.Plural.Contains(k[..k.LastIndexOf(LangpackRules.Sep)]), k));

        // What a pack is checked against: its base as the site shows it.
        Assert.Equal("Never mind", Catalog.Reference(fr, ChangesOf)[K("common", "cancel")]);
        // A built-in pack: its changes over the shipped texts; checked against the shipped ones.
        var en = Pack("en", "en", new() { [K("common", "cancel")] = "Never mind" }, builtin: true);
        Assert.Equal("Never mind", Catalog.Effective(en, ChangesOf)[K("common", "cancel")]);
        Assert.Equal("Cancel", Catalog.Reference(en, ChangesOf)[K("common", "cancel")]);
    }

    [Fact]
    public void Import_files_are_read_and_planned()
    {
        Assert.False(LangpackFile.TryRead("{nope", out _, out _, out _));
        Assert.False(LangpackFile.TryRead("[]", out _, out _, out _));
        Assert.False(LangpackFile.TryRead("""{"format":"other","messages":{}}""", out _, out _, out _));
        Assert.False(LangpackFile.TryRead(new string(' ', 10), out _, out _, out _));
        Assert.False(LangpackFile.TryRead("\"" + new string('x', LangpackRules.MaxBytes) + "\"", out _, out _, out _));

        var file = """
            {"format":"bytelog-langpack","version":1,"code":"FR","name":"Français","base":"en",
             "messages":{"common":{"save":"Enregistrer","cancel":"Annuler","bogus":"?","close":5},
                         "errors":{"entry.title_too_long":"Titre trop long"}}}
            """;
        Assert.True(LangpackFile.TryRead(file, out var texts, out var code, out var readIssues));
        Assert.Equal("fr", code);
        Assert.Single(readIssues);   // close: not text

        var current = new Dictionary<string, string>
        {
            [K("common", "save")] = "Enregistrer",
            [K("common", "close")] = "Fermer",
            [K("errors", "entry.title_too_long")] = "Au plus {0} caractères",
            [K("common", "ok")] = "OK",
        };
        var reference = Catalog.Texts("en");
        var plan = LangpackFile.Plan(current, texts, readIssues, Catalog.Known, reference, Catalog.Plural);
        Assert.Equal(1, plan.Added);       // cancel
        Assert.Equal(1, plan.Unchanged);   // save
        Assert.Equal(0, plan.Changed);
        Assert.Equal(1, plan.Removed);     // ok: not in the file
        Assert.Equal(["type", "unknown", "placeholders"], plan.Issues.Select(i => i.Code));
        // Where the file is wrong, the pack keeps its own text.
        Assert.Equal("Fermer", plan.Next[K("common", "close")]);
        Assert.Equal("Au plus {0} caractères", plan.Next[K("errors", "entry.title_too_long")]);
        Assert.False(plan.Next.ContainsKey(K("common", "ok")));
    }
}

public class LangpackFillerTests
{
    [Fact]
    public void Placeholders_travel_as_code_tags_and_come_back()
    {
        var body = LangpackFiller.BuildBody(["Saved {name} & <more>", "{0} of {1}"], out var codes);
        Assert.Equal("<seg id=\"1\">Saved <code id=\"1\"/> &amp; &lt;more&gt;</seg>\n\n<seg id=\"2\"><code id=\"2\"/> of <code id=\"3\"/></seg>", body);
        Assert.Equal(new Dictionary<int, string> { [1] = "name", [2] = "0", [3] = "1" }, codes);

        var reply = "<seg id=\"2\"><code id=\"3\"/>의 <code id=\"2\"/></seg>\n\n<seg id=\"1\"><code id=\"1\"/> 저장됨 &amp; &lt;더&gt;</seg>";
        var parts = LangpackFiller.ParseBody(reply, codes);
        Assert.Equal("{name} 저장됨 & <더>", parts[1]);
        Assert.Equal("{1}의 {0}", parts[2]);

        // Markup is kept for the check to refuse; an unknown code tag leaves nothing usable.
        var bad = LangpackFiller.ParseBody("<seg id=\"1\"><b>x</b> &lt;i&gt;</seg><seg id=\"2\"><code id=\"9\"/></seg>", codes);
        Assert.Equal("<b>x</b> <i>", bad[1]);
        Assert.True(LangpackRules.LooksLikeMarkup(bad[1]!));
        Assert.Null(bad[2]);
    }
}

public class LangpackTranslationTests
{
    private static (bool Ok, EntryDraft Draft, Dictionary<string, string[]> Errors) Validate(string? lang, string[]? translateTo, IReadOnlyCollection<string>? langs)
    {
        var ok = EntryRules.TryValidate(true, null, null, "제목", "본문", null, null, null, null, out var draft, out var errors,
            lang, translateTo, langs: langs);
        return (ok, draft, errors);
    }

    [Fact]
    public void Pack_languages_switched_on_are_post_languages_and_targets()
    {
        string[] langs = ["ko", "en", "ja", "fr", "zh-Hant"];
        var r = Validate("fr", ["ko", "zh-Hant", "fr", "ja"], langs);
        Assert.True(r.Ok, string.Join(",", r.Errors.SelectMany(e => e.Value)));
        Assert.Equal("fr", r.Draft.Lang);
        Assert.Equal(["ko", "ja", "zh-Hant"], r.Draft.Targets);

        // Not switched on (not in the list): refused, as before.
        Assert.False(Validate("de", null, langs).Ok);
        Assert.False(Validate("ko", ["de"], langs).Ok);
        // The built-in languages alone when no list is given (the old behaviour).
        Assert.False(Validate("fr", null, null).Ok);
        Assert.True(Validate("ja", ["ko"], null).Ok);
    }

    [Fact]
    public void The_prompt_names_pack_languages_in_English()
    {
        var message = TranslationRules.UserMessage("ko", "zh-Hant", "제목", "본문");
        Assert.StartsWith("Translate this post from Korean (ko) into Chinese", message);
        Assert.Contains("(zh-Hant)", message);
    }
}

public class LangpackEndpointTests
{
    [Fact]
    public void Changing_packs_is_for_admins_and_only_reading_is_public()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Services.AddSingleton(_ => NpgsqlDataSource.Create("Host=localhost"));
        builder.Services.AddSingleton(TimeProvider.System);
        builder.Services.AddSingleton<LlmSettingsStore>();
        builder.Services.AddSingleton<LlmTranslator>();
        LangpackEndpoints.AddLangpacks(builder.Services);
        var app = builder.Build();
        var admin = Bytelog.Api.Admin.AdminSettingsEndpoints.MapAdminGroup(app);
        LangpackEndpoints.MapLangpackEndpoints(app, admin);

        var endpoints = ((IEndpointRouteBuilder)app).DataSources.SelectMany(d => d.Endpoints).OfType<RouteEndpoint>()
            .Where(e => e.RoutePattern.RawText?.Contains("langpacks") == true).ToList();
        Assert.True(endpoints.Count >= 10);
        foreach (var e in endpoints)
        {
            var route = e.RoutePattern.RawText!;
            var methods = e.Metadata.GetMetadata<Microsoft.AspNetCore.Routing.HttpMethodMetadata>()?.HttpMethods ?? [];
            if (route.StartsWith("/api/admin/", StringComparison.Ordinal))
            {
                var policies = e.Metadata.GetOrderedMetadata<AuthorizationPolicy>();
                Assert.Contains(policies, p => p.Requirements.OfType<Microsoft.AspNetCore.Authorization.Infrastructure.RolesAuthorizationRequirement>()
                    .Any(r => r.AllowedRoles.Contains(Bytelog.Api.Auth.CurrentUser.AdminRole)));
                if (!methods.SequenceEqual(["GET"]))
                    Assert.NotNull(e.Metadata.GetMetadata<Microsoft.AspNetCore.RateLimiting.EnableRateLimitingAttribute>());
            }
            else
            {
                Assert.Equal(["GET"], methods);
            }
        }
    }
}
