using Bytelog.Api.Revisions;

namespace Bytelog.Api.Tests;

public class LineDiffTests
{
    [Theory]
    [InlineData("", "")]
    [InlineData("", "a")]
    [InlineData("a", "")]
    [InlineData("a\nb\nc", "a\nb\nc")]
    [InlineData("a\nb\nc", "a\nB\nc")]
    [InlineData("a\nb\nc", "a\nc")]
    [InlineData("a\nc", "a\nb\nc")]
    [InlineData("a\n", "a")]
    [InlineData("x\ny\nz", "z\ny\nx")]
    [InlineData("첫 줄\n둘째 줄\n", "첫 줄\n새 줄\n둘째 줄\n끝")]
    public void Apply_of_diff_reproduces_the_target(string a, string b)
        => Assert.Equal(b, LineDiff.Apply(a, LineDiff.Diff(a, b)));

    [Fact]
    public void Small_edit_in_long_text_yields_a_small_delta()
    {
        var a = string.Join('\n', Enumerable.Range(0, 2000).Select(i => $"line {i}"));
        var b = a.Replace("line 1000", "line 1000 (edited)");
        var ops = LineDiff.Diff(a, b);
        // DiffOp holds an array, so compare the stored (JSON) form rather than records.
        Assert.Equal("""[{"k":1000},{"i":["line 1000 (edited)"]},{"d":1},{"k":999}]""", System.Text.Json.JsonSerializer.Serialize(ops));
    }

    [Fact]
    public void Random_edits_round_trip()
    {
        var rng = new Random(12345);
        string[] pool = ["가", "나", "다", "", "  들여쓰기", "abc", "x"];
        for (var t = 0; t < 500; t++)
        {
            var a = string.Join('\n', Enumerable.Range(0, rng.Next(0, 30)).Select(_ => pool[rng.Next(pool.Length)]));
            var b = string.Join('\n', Enumerable.Range(0, rng.Next(0, 30)).Select(_ => pool[rng.Next(pool.Length)]));
            Assert.Equal(b, LineDiff.Apply(a, LineDiff.Diff(a, b)));
        }
    }

    [Fact]
    public void Huge_middle_falls_back_to_replace_and_still_round_trips()
    {
        var a = string.Join('\n', Enumerable.Range(0, 1500).Select(i => $"a{i}"));
        var b = string.Join('\n', Enumerable.Range(0, 1500).Select(i => $"b{i}"));
        var ops = LineDiff.Diff(a, b);
        Assert.Equal(2, ops.Count);
        Assert.Equal(b, LineDiff.Apply(a, ops));
    }

    [Fact]
    public void Apply_rejects_a_diff_for_another_text()
        => Assert.Throws<InvalidDataException>(() => LineDiff.Apply("one line", [new DiffOp(Keep: 5)]));
}
