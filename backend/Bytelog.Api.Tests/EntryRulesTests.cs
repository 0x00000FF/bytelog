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

    [Theory]
    [InlineData("protected")]
    [InlineData("unlisted")]
    public void Replies_cannot_pick_protected_or_unlisted(string visibility)
        => Assert.Contains("visibility", Validate(isRoot: false, title: null, visibility: visibility, body: null, protection: ValidProtection).Errors.Keys);

    [Theory]
    [InlineData("public")]
    [InlineData("private")]
    public void Replies_are_public_or_private(string visibility)
        => Assert.True(Validate(isRoot: false, title: null, visibility: visibility).Ok);

    [Fact]
    public void A_reply_is_encrypted_when_it_carries_protection()
    {
        var r = Validate(isRoot: false, title: null, visibility: "private", body: null, protection: ValidProtection);
        Assert.True(r.Ok, string.Join(",", r.Errors.Keys));
        Assert.True(r.Draft.Encrypted);
        Assert.Equal(Visibility.Private, r.Draft.Visibility);
        Assert.Contains("body", Validate(isRoot: false, title: null, body: "평문", protection: ValidProtection).Errors.Keys);
        Assert.False(Validate(isRoot: false, title: null).Draft.Encrypted);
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
        Assert.True(Validate(body: "", refs: [new(Title: "예시", Url: "https://example.com")]).Ok);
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
            refs: [new(Title: "a", Url: "https://a.example")]).Errors.Keys);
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
        => Assert.Contains("references[0]", Validate(refs: [new(Title: "t", Url: url)]).Errors.Keys);

    [Fact]
    public void Entry_reference_needs_a_valid_public_id()
    {
        Assert.Contains("references[0]", Validate(refs: [new(EntryId: "42")]).Errors.Keys);
        var r = Validate(refs: [new(EntryId: "AbCdEfGh1234", Label: " 앞 글 ")]);
        Assert.Equal(new ReferenceDraft("entry", EntryId: "AbCdEfGh1234", Label: "앞 글"), r.Draft.References[0]);
    }

    [Fact]
    public void Web_reference_is_authors_title_url()
    {
        var r = Validate(refs: [new(Kind: "web", Authors: "Microsoft", Title: " ASP.NET Core 문서 ", Url: "https://Learn.Microsoft.com/aspnet")]);
        Assert.Equal(new ReferenceDraft("web", Authors: "Microsoft", Title: "ASP.NET Core 문서", Url: "https://learn.microsoft.com/aspnet"),
            r.Draft.References[0]);
        Assert.Contains("references[0]", Validate(refs: [new(Kind: "web", Url: "https://a.example")]).Errors.Keys);   // no title
        Assert.Contains("references[0]", Validate(refs: [new(Kind: "web", Title: "t")]).Errors.Keys);                 // no url
    }

    [Fact]
    public void Publication_reference_has_the_full_citation()
    {
        var r = Validate(refs: [new(Authors: "홍길동, 김철수", Date: "2024-03", Title: "한국어 형태소 분석", Publisher: "정보과학회논문지",
            Volume: "51", Issue: "3", PageStart: "245", PageEnd: "260", Doi: "https://doi.org/10.5626/JOK.2024.51.3.245")]);
        Assert.True(r.Ok, string.Join(", ", r.Errors.SelectMany(e => e.Value)));
        var p = r.Draft.References[0];
        Assert.Equal("publication", p.Kind);   // inferred from the publication-only fields
        Assert.Equal("10.5626/JOK.2024.51.3.245", p.Doi);
        Assert.Equal(("51", "3", "245", "260"), (p.Volume, p.Issue, p.PageStart, p.PageEnd));
    }

    [Theory]
    [InlineData("2024-13", null, null, null)]                       // bad month
    [InlineData("24", null, null, null)]                            // bad year
    [InlineData(null, null, "10", null)]                            // end page without start
    [InlineData(null, "not-a-doi", null, null)]                     // bad DOI
    [InlineData(null, "10.1000/x", null, "https://a.example")]      // both DOI and URL
    public void Publication_rejects_bad_fields(string? date, string? doi, string? pageEnd, string? url)
        => Assert.Contains("references[0]", Validate(refs: [new(Kind: "publication", Authors: "A", Title: "T",
            Date: date, Doi: doi, PageEnd: pageEnd, Url: url)]).Errors.Keys);

    [Fact]
    public void Publication_needs_authors_and_title()
    {
        Assert.Contains("references[0]", Validate(refs: [new(Kind: "publication", Title: "T")]).Errors.Keys);
        Assert.Contains("references[0]", Validate(refs: [new(Kind: "publication", Authors: "A")]).Errors.Keys);
        Assert.Contains("references[0]", Validate(refs: [new(Kind: "book", Authors: "A", Title: "T")]).Errors.Keys);
    }

    [Theory]
    [InlineData("10.1000/xyz123", "10.1000/xyz123")]
    [InlineData("doi:10.1000/xyz123", "10.1000/xyz123")]
    [InlineData(" https://dx.doi.org/10.1000/xyz123 ", "10.1000/xyz123")]
    public void Doi_is_normalized(string raw, string expected)
    {
        Assert.True(EntryRules.TryNormalizeDoi(raw, out var doi));
        Assert.Equal(expected, doi);
    }

    [Fact]
    public void References_are_deduplicated()
    {
        var r = Validate(refs: [new(EntryId: "AbCdEfGh1234"), new(Title: "a", Url: "https://Example.com"),
            new(EntryId: "AbCdEfGh1234", Label: "again"), new(Title: "b", Url: "https://example.com/")]);
        Assert.Equal(2, r.Draft.References.Count);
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

    [Fact]
    public void Comments_cannot_have_tags()
    {
        var r = Validate(isRoot: false, title: null, visibility: "public", tags: ["태그"]);
        Assert.False(r.Ok);
        Assert.Equal(["reply.no_tags"], r.Errors["tags"]);
        Assert.True(Validate(isRoot: false, title: null, visibility: "public", tags: []).Ok);
    }
}

public class PublishAtTests
{
    private static readonly DateTime Now = new(2026, 12, 20, 9, 0, 30, DateTimeKind.Utc);

    private static EntryDraft Draft(string visibility = "private", bool isRoot = true)
    {
        Assert.True(EntryRules.TryValidate(isRoot, visibility, null, isRoot ? "제목" : null, "본문", null, null, null, null, out var d, out _));
        return d;
    }

    private static (bool Ok, DateTime? At, string? Error) Check(DateTimeOffset? at, EntryDraft draft, bool isRoot = true)
    {
        var ok = EntryRules.TryValidatePublishAt(at, isRoot, draft, Now, out var publishAt, out var errors);
        return (ok, publishAt, errors.TryGetValue("publishAt", out var e) ? e[0] : null);
    }

    [Fact]
    public void No_schedule_is_fine()
        => Assert.Equal((true, null, null), Check(null, Draft("public")));

    [Fact]
    public void A_private_post_goes_public_later_kept_to_the_minute()
    {
        var r = Check(new DateTimeOffset(2026, 12, 25, 18, 30, 45, TimeSpan.FromHours(9)), Draft());
        Assert.True(r.Ok);
        Assert.Equal(new DateTime(2026, 12, 25, 9, 30, 0, DateTimeKind.Utc), r.At);
        Assert.Equal(DateTimeKind.Utc, r.At!.Value.Kind);
    }

    [Theory]
    [InlineData("public")]
    [InlineData("unlisted")]
    public void Only_a_private_post_waits(string visibility)
        => Assert.Equal("entry.schedule_invalid", Check(Now.AddDays(1), Draft(visibility)).Error);

    [Fact]
    public void Replies_are_never_scheduled()
        => Assert.Equal("entry.schedule_invalid", Check(Now.AddDays(1), Draft(isRoot: false), isRoot: false).Error);

    [Fact]
    public void The_time_must_be_ahead_and_not_too_far()
    {
        Assert.Equal("entry.schedule_past", Check(Now.AddMinutes(-1), Draft()).Error);
        Assert.Equal("entry.schedule_past", Check(Now, Draft()).Error);   // within this minute: already past
        Assert.True(Check(Now.AddMinutes(1), Draft()).Ok);
        Assert.Equal("entry.schedule_far", Check(Now + EntryRules.MaxSchedule + TimeSpan.FromDays(1), Draft()).Error);
    }
}
