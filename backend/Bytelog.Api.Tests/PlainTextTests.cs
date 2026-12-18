using Bytelog.Api.Text;

namespace Bytelog.Api.Tests;

public class PlainTextTests
{
    [Fact]
    public void Normalizes_line_endings_and_keeps_tabs()
        => Assert.Equal("a\nb\nc\td", PlainText.Normalize("a\r\nb\rc\td"));

    [Fact]
    public void Removes_nul_and_other_controls()
        => Assert.Equal("ab", PlainText.Normalize("a\0\u0007b"));

    [Fact]
    public void Removes_bidi_overrides()
        => Assert.Equal("abc", PlainText.Normalize("a\u202Eb\u2066c"));

    [Fact]
    public void Drops_unpaired_surrogates_but_keeps_pairs()
        => Assert.Equal("x😀y", PlainText.Normalize("x\uD800😀y\uDC00"));

    [Fact]
    public void Applies_nfc()
        => Assert.Equal("한", PlainText.Normalize("한")); // 한 (jamo → syllable)

    [Fact]
    public void Leaves_markup_untouched_because_it_is_just_text()
        => Assert.Equal("<script>alert(1)</script> **bold**", PlainText.Normalize("<script>alert(1)</script> **bold**"));

    [Fact]
    public void Single_line_folds_newlines_and_trims()
        => Assert.Equal("a  b", PlainText.Normalize("  a\n\tb \n", singleLine: true));

    [Fact]
    public void Length_counts_graphemes()
        => Assert.Equal(2, PlainText.Length("👍🏽é"));
}
