using Bytelog.Api.Entries;

namespace Bytelog.Api.Tests;

public class SearchTermsTests
{
    [Fact]
    public void Splits_on_whitespace_and_dedupes_case_insensitively()
        => Assert.Equal(["ASP.NET", "블로그"], EntryService.SearchTerms("  ASP.NET \t 블로그 asp.net\n"));

    [Fact]
    public void Empty_or_control_only_query_has_no_terms()
    {
        Assert.Empty(EntryService.SearchTerms(null));
        Assert.Empty(EntryService.SearchTerms(" \0 ‮ "));
    }

    [Fact]
    public void Caps_term_count_and_length()
    {
        var terms = EntryService.SearchTerms(string.Join(' ', Enumerable.Range(0, 9).Select(i => $"t{i}")) + " " + new string('가', 80));
        Assert.Equal(EntryService.MaxSearchTerms, terms.Count);
        Assert.All(terms, t => Assert.True(t.Length <= EntryService.MaxSearchTermLength));
    }
}
