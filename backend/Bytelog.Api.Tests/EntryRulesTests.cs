using Bytelog.Api.Entries;

namespace Bytelog.Api.Tests;

public class EntryRulesTests
{
    private static readonly ProtectionInput ValidProtection = new(
        600_000, Convert.ToBase64String(new byte[16]), Convert.ToBase64String(new byte[12]), Convert.ToBase64String(new byte[48]));

    private static (bool Ok, EntryDraft Draft, Dictionary<string, string[]> Errors) Validate(
        bool isRoot = true, string? visibility = null, string? title = "제목", string? body = "본문",
        string[]? tags = null, Guid[]? files = null, EntryReferenceInput[]? refs = null, ProtectionInput? protection = null,
        string? category = null)
    {
        var ok = EntryRules.TryValidate(isRoot, visibility, category, title, body, tags, files, refs, protection, out var d, out var e);
        return (ok, d, e);
    }

    [Fact]
    public void Defaults_to_public()
        => Assert.Equal(Visibility.Public, Validate().Draft.Visibility);

    [Theory]
    [InlineData("public", Visibility.Public)]
    [InlineData("UNLISTED", Visibility.Unlisted)]
    [InlineData("private", Visibility.Private)]
    public void Parses_visibility(string raw, Visibility expected)
        => Assert.Equal(expected, Validate(visibility: raw).Draft.Visibility);

    [Fact]
    public void Rejects_unknown_visibility()
        => Assert.Contains("visibility", Validate(visibility: "friends").Errors.Keys);

    [Fact]
    public void Root_requires_title_reply_does_not()
    {
        Assert.Contains("title", Validate(isRoot: true, title: "  ").Errors.Keys);
        var reply = Validate(isRoot: false, title: null);
        Assert.True(reply.Ok);
        Assert.Null(reply.Draft.Title);
    }

    [Fact]
    public void Needs_some_content()
    {
        Assert.Contains("body", Validate(body: " \n ").Errors.Keys);
        Assert.True(Validate(body: "", refs: [new(null, "https://example.com", null)]).Ok);
        Assert.True(Validate(body: "", files: [Guid.NewGuid()]).Ok);
    }

    [Fact]
    public void Protected_entry_carries_only_ciphertext()
    {
        var ok = Validate(visibility: "protected", body: null, protection: ValidProtection, files: [Guid.NewGuid()], tags: ["비밀"]);
        Assert.True(ok.Ok);
        Assert.Equal(600_000, ok.Draft.Protection!.Iterations);
        Assert.Equal("제목", ok.Draft.Title); // the root title stays plain so it can be listed

        Assert.Contains("body", Validate(visibility: "protected", body: "평문", protection: ValidProtection).Errors.Keys);
        Assert.Contains("references", Validate(visibility: "protected", body: null, protection: ValidProtection,
            refs: [new(null, "https://a.example", null)]).Errors.Keys);
        Assert.Contains("protection", Validate(visibility: "protected", body: null).Errors.Keys);
        Assert.Contains("title", Validate(isRoot: false, visibility: "protected", title: "새는 제목", body: null, protection: ValidProtection).Errors.Keys);
    }

    [Fact]
    public void Protection_parameters_are_checked()
    {
        var weak = ValidProtection with { Iterations = 1000 };
        var badIv = ValidProtection with { Iv = Convert.ToBase64String(new byte[16]) };
        var shortSalt = ValidProtection with { Salt = Convert.ToBase64String(new byte[8]) };
        var tagOnly = ValidProtection with { Ciphertext = Convert.ToBase64String(new byte[16]) };
        var notB64 = ValidProtection with { Ciphertext = "!!!" };
        foreach (var p in new[] { weak, badIv, shortSalt, tagOnly, notB64 })
            Assert.Contains("protection", Validate(visibility: "protected", body: null, protection: p).Errors.Keys);
    }

    [Fact]
    public void Non_protected_entry_rejects_protection()
        => Assert.Contains("protection", Validate(protection: ValidProtection).Errors.Keys);

    [Fact]
    public void Tags_are_normalized_and_deduplicated()
    {
        Assert.False(Validate(tags: ["#ASP.NET"]).Ok); // '.' is not allowed
        var r = Validate(tags: ["#CSharp", "닷넷", " Dot  Net ", "닷넷", "csharp"]);
        Assert.True(r.Ok);
        Assert.Equal(["csharp", "닷넷", "dot-net"], r.Draft.Tags);
    }

    [Theory]
    [InlineData("javascript:alert(1)")]
    [InlineData("data:text/html,hi")]
    [InlineData("/relative/path")]
    [InlineData("https://good.example@evil.example/")]
    [InlineData("https://exa mple.com")]
    public void Rejects_unsafe_or_relative_urls(string url)
        => Assert.Contains("references[0]", Validate(refs: [new(null, url, null)]).Errors.Keys);

    [Fact]
    public void Reference_needs_exactly_one_valid_target()
    {
        Assert.Contains("references[0]", Validate(refs: [new("AbCdEfGh1234", "https://a.example", null)]).Errors.Keys);
        Assert.Contains("references[0]", Validate(refs: [new(null, null, "label only")]).Errors.Keys);
        Assert.Contains("references[0]", Validate(refs: [new("42", null, null)]).Errors.Keys);
    }

    [Fact]
    public void References_mix_entries_and_urls_and_dedupe()
    {
        var r = Validate(refs: [new("AbCdEfGh1234", null, " 앞 글 "), new(null, "https://Example.com", null), new("AbCdEfGh1234", null, null)]);
        Assert.True(r.Ok);
        Assert.Equal(2, r.Draft.References.Count);
        Assert.Equal(new ReferenceDraft("AbCdEfGh1234", null, "앞 글"), r.Draft.References[0]);
        Assert.Equal("https://example.com/", r.Draft.References[1].Url);
    }

    [Fact]
    public void Enforces_limits()
    {
        Assert.Contains("title", Validate(title: new string('가', EntryRules.MaxTitleLength + 1)).Errors.Keys);
        Assert.Contains("tags", Validate(tags: Enumerable.Range(0, 11).Select(i => $"t{i}").ToArray()).Errors.Keys);
        Assert.Contains("fileIds", Validate(files: Enumerable.Range(0, 11).Select(_ => Guid.NewGuid()).ToArray()).Errors.Keys);
    }

    [Fact]
    public void Posts_may_have_a_category_replies_may_not()
    {
        Assert.Null(Validate().Draft.Category);
        Assert.Equal("닷넷-개발", Validate(category: " 닷넷 개발 ").Draft.Category);
        Assert.Contains("category", Validate(isRoot: false, title: null, category: "dev").Errors.Keys);
        Assert.Contains("category", Validate(category: "a/b").Errors.Keys);
    }

    [Fact]
    public void Protected_posts_keep_their_category_in_the_clear()
        => Assert.Equal("travel", Validate(visibility: "protected", body: null, protection: ValidProtection, category: "Travel").Draft.Category);

    [Theory]
    [InlineData("개발 일지", true, "개발 일지")]
    [InlineData("  ", false, "")]
    public void Category_names_are_plain_single_line_text(string raw, bool ok, string expected)
    {
        Assert.Equal(ok, EntryRules.TryNormalizeCategoryName(raw, out var name));
        if (ok) Assert.Equal(expected, name);
    }

    [Fact]
    public void Public_ids_are_random_base62()
    {
        var a = PublicId.New();
        Assert.True(PublicId.IsValid(a));
        Assert.NotEqual(a, PublicId.New());
        Assert.False(PublicId.IsValid("short"));
        Assert.False(PublicId.IsValid("AbCdEfGh123!"));
    }
}
