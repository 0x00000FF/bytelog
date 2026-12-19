using System.Text.Json;
using System.Text.Json.Nodes;
using Bytelog.Api.Entries;

namespace Bytelog.Api.Revisions;

public sealed record ProtectionContent(int Iterations, string Salt, string Iv, string Ciphertext);

/// <summary>Everything that makes up one version of an entry. References to entries use public ids.</summary>
public sealed record RevisionContent(
    string Visibility, string? Category, string? Title, string Body,
    IReadOnlyList<string> Tags, IReadOnlyList<Guid> FileIds, IReadOnlyList<ReferenceDraft> References,
    ProtectionContent? Protection, string Format = Docs.BodyFormats.Text)
{
    public static RevisionContent From(EntryDraft d) => new(
        d.Visibility.ToDb(), d.Category, d.Title, d.Body, d.Tags, d.FileIds, d.References,
        d.Protection is { } p
            ? new ProtectionContent(p.Iterations, Convert.ToBase64String(p.Salt), Convert.ToBase64String(p.Iv), Convert.ToBase64String(p.Ciphertext))
            : null,
        d.Format);
}

/// <summary>Turns consecutive revisions into deltas and back.</summary>
public static class RevisionCodec
{
    public const int SnapshotEvery = 10;

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>Revision 1, 11, 21, ... are snapshots; so is anything involving ciphertext.</summary>
    public static bool NeedsSnapshot(int revision, RevisionContent? previous, RevisionContent next) =>
        revision == 1 || (revision - 1) % SnapshotEvery == 0 || previous?.Protection is not null || next.Protection is not null;

    public static JsonObject Snapshot(RevisionContent c) => JsonSerializer.SerializeToNode(c, Json)!.AsObject();

    /// <summary>Changed fields under "set" (whole values), the body as a line diff under "body". Empty when nothing changed.</summary>
    public static JsonObject Delta(RevisionContent previous, RevisionContent next)
    {
        var a = Snapshot(previous);
        var b = Snapshot(next);
        var set = new JsonObject();
        foreach (var (key, value) in b)
        {
            if (key == "body") continue;
            if (!JsonNode.DeepEquals(a[key], value)) set[key] = value?.DeepClone();
        }

        var delta = new JsonObject();
        if (set.Count > 0) delta["set"] = set;
        if (previous.Body != next.Body) delta["body"] = JsonSerializer.SerializeToNode(LineDiff.Diff(previous.Body, next.Body), Json);
        return delta;
    }

    public static bool IsEmpty(JsonObject delta) => delta.Count == 0;

    public static RevisionContent Apply(RevisionContent previous, JsonObject delta)
    {
        var o = Snapshot(previous);
        if (delta["set"] is JsonObject set)
            foreach (var (key, value) in set) o[key] = value?.DeepClone();
        if (delta["body"] is JsonArray ops)
            o["body"] = LineDiff.Apply(previous.Body, ops.Deserialize<List<DiffOp>>(Json)!);
        return Read(o);
    }

    public static RevisionContent Read(JsonObject snapshot) =>
        snapshot.Deserialize<RevisionContent>(Json) ?? throw new InvalidDataException("Empty revision.");
}
