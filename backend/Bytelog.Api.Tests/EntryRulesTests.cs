using Bytelog.Api.Entries;

namespace Bytelog.Api.Tests;

public class EntryRulesTests
{
    private static (bool Ok, EntryDraft Draft, Dictionary<string, string[]> Errors) Validate(
        bool isRoot = true, string? title = "제목", string? body = "본문",
        string[]? tags = null, Guid[]? files = null, EntryReferenceInput[]? refs = null)
    {
        var ok = EntryRules.TryValidate(isRoot, title, body, tags, files, refs, out var d, out var e);
        return (ok, d, e);
    }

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
    public void Tags_are_normalized_and_deduplicated()
    {
        var r = Validate(tags: ["#ASP.NET", "닷넷", " Dot Net ", "닷넷"]);
        Assert.False(r.Ok); // '.' is not allowed
        r = Validate(tags: ["#CSharp", "닷넷", " Dot  Net ", "닷넷", "csharp"]);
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
    public void Reference_needs_exactly_one_target()
    {
        Assert.Contains("references[0]", Validate(refs: [new(1, "https://a.example", null)]).Errors.Keys);
        Assert.Contains("references[0]", Validate(refs: [new(null, null, "label only")]).Errors.Keys);
    }

    [Fact]
    public void References_mix_entries_and_urls_and_dedupe()
    {
        var r = Validate(refs: [new(42, null, " 앞 글 "), new(null, "https://Example.com", null), new(42, null, null)]);
        Assert.True(r.Ok);
        Assert.Equal(2, r.Draft.References.Count);
        Assert.Equal(new ReferenceDraft(42, null, "앞 글"), r.Draft.References[0]);
        Assert.Equal("https://example.com/", r.Draft.References[1].Url);
    }

    [Fact]
    public void Enforces_limits()
    {
        Assert.Contains("title", Validate(title: new string('가', EntryRules.MaxTitleLength + 1)).Errors.Keys);
        Assert.Contains("tags", Validate(tags: Enumerable.Range(0, 11).Select(i => $"t{i}").ToArray()).Errors.Keys);
        Assert.Contains("fileIds", Validate(files: Enumerable.Range(0, 11).Select(_ => Guid.NewGuid()).ToArray()).Errors.Keys);
    }
}
