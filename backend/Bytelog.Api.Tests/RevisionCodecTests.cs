using Bytelog.Api.Entries;
using Bytelog.Api.Revisions;

namespace Bytelog.Api.Tests;

public class RevisionCodecTests
{
    private static RevisionContent Content(string body = "첫 줄\n둘째 줄", string? title = "제목", string? category = "dev",
        string[]? tags = null, ReferenceDraft[]? refs = null, ProtectionContent? protection = null, string visibility = "public") =>
        new(visibility, category, title, body, tags ?? ["a"], [], refs ?? [], protection);

    private static void AssertSame(RevisionContent expected, RevisionContent actual) =>
        Assert.Equal(RevisionCodec.Snapshot(expected).ToJsonString(), RevisionCodec.Snapshot(actual).ToJsonString());

    [Fact]
    public void Delta_holds_only_what_changed()
    {
        var delta = RevisionCodec.Delta(Content(), Content(body: "첫 줄\n고친 둘째 줄", tags: ["a", "b"]));
        var expected = System.Text.Json.Nodes.JsonNode.Parse("""{"set":{"tags":["a","b"]},"body":[{"k":1},{"i":["고친 둘째 줄"]},{"d":1}]}""");
        Assert.True(System.Text.Json.Nodes.JsonNode.DeepEquals(expected, delta), delta.ToJsonString());
    }

    [Fact]
    public void Unchanged_content_gives_an_empty_delta()
        => Assert.True(RevisionCodec.IsEmpty(RevisionCodec.Delta(Content(), Content())));

    [Fact]
    public void Apply_of_delta_rebuilds_the_next_revision()
    {
        var a = Content();
        var b = Content(body: "새 첫 줄\n둘째 줄\n셋째 줄", title: "새 제목", category: null,
            refs: [new ReferenceDraft("web", Title: "t", Url: "https://a.example/")]);
        AssertSame(b, RevisionCodec.Apply(a, RevisionCodec.Delta(a, b)));
    }

    [Fact]
    public void Replaying_a_chain_of_deltas_matches_the_latest()
    {
        var rng = new Random(7);
        var current = Content();
        var snapshot = RevisionCodec.Snapshot(current);
        var deltas = new List<System.Text.Json.Nodes.JsonObject>();
        for (var i = 0; i < 30; i++)
        {
            var lines = current.Body.Split('\n').ToList();
            lines.Insert(rng.Next(lines.Count + 1), $"줄 {i}");
            if (lines.Count > 3 && rng.Next(2) == 0) lines.RemoveAt(rng.Next(lines.Count));
            var next = current with { Body = string.Join('\n', lines), Title = $"제목 {i % 4}" };
            deltas.Add(RevisionCodec.Delta(current, next));
            current = next;
        }
        var rebuilt = deltas.Aggregate(RevisionCodec.Read(snapshot), RevisionCodec.Apply);
        AssertSame(current, rebuilt);
    }

    [Theory]
    [InlineData(1, true)]
    [InlineData(2, false)]
    [InlineData(10, false)]
    [InlineData(11, true)]
    [InlineData(21, true)]
    public void Snapshots_every_tenth_revision(int revision, bool snapshot)
        => Assert.Equal(snapshot, RevisionCodec.NeedsSnapshot(revision, Content(), Content()));

    [Fact]
    public void Protected_revisions_are_always_snapshots()
    {
        var p = new ProtectionContent(600_000, "c2FsdA==", "aXY=", "Y3Q=");
        Assert.True(RevisionCodec.NeedsSnapshot(5, Content(), Content(body: "", protection: p, visibility: "protected")));
        Assert.True(RevisionCodec.NeedsSnapshot(5, Content(body: "", protection: p, visibility: "protected"), Content()));
    }
}
