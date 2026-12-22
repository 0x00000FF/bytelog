using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Json.Schema;

namespace Bytelog.Api.Extensions;

/// <summary>
/// A plugin block's data schema: JSON Schema draft 2020-12 (JsonSchema.Net). Each schema is built in
/// its own registry, so one package's <c>$id</c> never meets another's, and nothing is ever fetched:
/// a <c>$ref</c> that leaves the file (and the standard meta-schemas) makes the schema invalid.
/// Before anything is built its shape is checked (<see cref="SchemaShape"/>): its size, its depth,
/// and its references, which may not lead back to where they start.
/// </summary>
public static class ExtensionSchema
{
    public const string Dialect = "https://json-schema.org/draft/2020-12/schema";

    /// <summary>The schema in a file, or null when the file is not a usable draft 2020-12 schema.</summary>
    public static JsonSchema? TryCompile(byte[] bytes)
    {
        string text;
        try
        {
            text = new UTF8Encoding(false, throwOnInvalidBytes: true).GetString(bytes);
        }
        catch (DecoderFallbackException)
        {
            return null;
        }
        if (text.Length > 0 && text[0] == '\uFEFF') text = text[1..];
        return TryCompile(text);
    }

    public static JsonSchema? TryCompile(string text)
    {
        try
        {
            using var doc = JsonDocument.Parse(text, new JsonDocumentOptions { MaxDepth = 64 });
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return null;
            if (root.TryGetProperty("$schema", out var dialect) && (dialect.ValueKind != JsonValueKind.String || dialect.GetString() != Dialect))
                return null;
            // Its size and depth, and its references: in the file, to a schema, never leading back (nothing is fetched).
            if (!SchemaShape.IsAcceptable(root)) return null;
            // The schema must itself be valid against the draft 2020-12 meta-schema.
            if (!MetaSchemas.Draft202012.Evaluate(root, new EvaluationOptions { OutputFormat = OutputFormat.Flag }).IsValid) return null;
            var options = new BuildOptions { SchemaRegistry = new SchemaRegistry() };
            var schema = JsonSchema.Build(root.Clone(), options, new Uri($"urn:bytelog:plugin-schema:{Guid.NewGuid():N}"));
            // Evaluating once resolves what the root refers to: one that cannot be found fails here, not on a reader's post.
            using var empty = JsonDocument.Parse("{}");
            schema.Evaluate(empty.RootElement, new EvaluationOptions { OutputFormat = OutputFormat.Flag });
            return schema;
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            return null;
        }
    }

    /// <summary>Whether a block's data satisfies its schema.</summary>
    public static bool IsValid(JsonSchema schema, JsonNode data) => IsValid(schema, data.ToJsonString());

    /// <summary>Whether data (JSON text) satisfies the schema.</summary>
    public static bool IsValid(JsonSchema schema, string data)
    {
        try
        {
            using var doc = JsonDocument.Parse(data);
            return schema.Evaluate(doc.RootElement, new EvaluationOptions { OutputFormat = OutputFormat.Flag }).IsValid;
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            return false;
        }
    }

    /// <summary>Evaluations running at once, in the whole process (one that ran out of time keeps its place until it ends).</summary>
    private const int MaxRunning = 2;
    private static readonly SemaphoreSlim Running = new(MaxRunning, MaxRunning);

    /// <summary>
    /// Whether data satisfies the schema, within what is left of <paramref name="budget"/>; null when
    /// the time ran out first (the evaluation is not waited for). The time it took is charged to the budget.
    /// </summary>
    public static async Task<bool?> IsValidWithinAsync(JsonSchema schema, string data, SchemaBudget budget)
    {
        var started = Stopwatch.GetTimestamp();
        try
        {
            var left = budget.Left;
            if (left <= TimeSpan.Zero || !await Running.WaitAsync(left)) return null;
            var run = Task.Run(() =>
            {
                try { return IsValid(schema, data); }
                finally { Running.Release(); }
            });
            left = budget.Left - Stopwatch.GetElapsedTime(started);
            if (left <= TimeSpan.Zero) left = TimeSpan.FromMilliseconds(1);
            if (await Task.WhenAny(run, Task.Delay(left)) != run) return null;
            return await run;
        }
        finally
        {
            budget.Charge(Stopwatch.GetElapsedTime(started));
        }
    }
}

/// <summary>Time that schema evaluations may take in all, for one request.</summary>
public sealed class SchemaBudget(TimeSpan limit)
{
    /// <summary>What a post's plugin blocks may take, when it is saved and when it is read.</summary>
    public static readonly TimeSpan PerDocument = TimeSpan.FromMilliseconds(300);

    private long _spentTicks;

    public static SchemaBudget ForDocument() => new(PerDocument);

    public TimeSpan Spent => TimeSpan.FromTicks(Interlocked.Read(ref _spentTicks));
    public TimeSpan Left => limit - Spent;
    public bool Exhausted => Left <= TimeSpan.Zero;

    public void Charge(TimeSpan t) => Interlocked.Add(ref _spentTicks, t.Ticks);
}

/// <summary>
/// The shape of a block schema, checked before it is built: at most <see cref="MaxNodes"/> objects,
/// nested at most <see cref="MaxDepth"/> deep, at most <see cref="MaxRefs"/> <c>$ref</c>s. Each
/// <c>$ref</c> is "#", an anchor ("#name") or a JSON pointer ("#/…") to a schema of the file; following
/// the references and the subschemas never comes back to where it started (a reference to itself or to
/// a schema it is part of), and the schema they unfold into has at most <see cref="MaxUnfolded"/>
/// schemas. <c>$dynamicRef</c> and <c>$recursiveRef</c> (and their anchors), and <c>$id</c> or
/// <c>$schema</c> below the root, are refused.
/// </summary>
public static class SchemaShape
{
    public const int MaxNodes = 500;
    public const int MaxDepth = 32;
    public const int MaxRefs = 50;
    /// <summary>Schemas once every reference is replaced by what it points at (references may share a target).</summary>
    public const int MaxUnfolded = 5000;

    private static readonly string[] Refused = ["$dynamicRef", "$recursiveRef", "$dynamicAnchor", "$recursiveAnchor"];

    /// <summary>Keywords whose value is a schema.</summary>
    private static readonly string[] OneSchema =
    [
        "not", "if", "then", "else", "items", "contains", "additionalProperties", "propertyNames",
        "unevaluatedItems", "unevaluatedProperties", "contentSchema", "additionalItems",
    ];

    /// <summary>Keywords whose value is an array of schemas.</summary>
    private static readonly string[] SchemaArrays = ["allOf", "anyOf", "oneOf", "prefixItems"];

    /// <summary>Keywords whose value is an object of schemas.</summary>
    private static readonly string[] SchemaMaps = ["properties", "patternProperties", "dependentSchemas", "$defs", "definitions"];

    private sealed class Graph
    {
        /// <summary>Schemas by their JSON pointer (tokens escaped as in a pointer, joined by "/").</summary>
        public readonly Dictionary<string, List<string>> Children = new(StringComparer.Ordinal);
        public readonly Dictionary<string, List<string>> RefTexts = new(StringComparer.Ordinal);
        public readonly Dictionary<string, string> Anchors = new(StringComparer.Ordinal);
        public int Refs;
    }

    public static bool IsAcceptable(JsonElement root)
    {
        var objects = 0;
        if (!Size(root, 1, ref objects)) return false;

        var g = new Graph();
        if (!Collect(root, "", g, isRoot: true)) return false;
        if (g.Refs > MaxRefs) return false;

        // Every reference resolved to a schema of the file.
        var edges = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        foreach (var (node, children) in g.Children)
        {
            var all = new List<string>(children);
            foreach (var text in g.RefTexts.GetValueOrDefault(node) ?? [])
            {
                if (Resolve(text, g) is not { } target) return false;
                all.Add(target);
            }
            edges[node] = all;
        }

        // No way back (an iterative depth-first search), and a bounded unfolding.
        var state = new Dictionary<string, int>(StringComparer.Ordinal);   // 1: on the path, 2: done
        var unfolded = new Dictionary<string, long>(StringComparer.Ordinal);
        var stack = new Stack<(string Node, int Next)>();
        stack.Push(("", 0));
        state[""] = 1;
        while (stack.Count > 0)
        {
            var (node, next) = stack.Pop();
            var list = edges[node];
            if (next < list.Count)
            {
                stack.Push((node, next + 1));
                var to = list[next];
                switch (state.GetValueOrDefault(to))
                {
                    case 1: return false;   // a cycle
                    case 2: continue;
                    default:
                        state[to] = 1;
                        stack.Push((to, 0));
                        continue;
                }
            }
            long total = 1;
            foreach (var to in list) total = Math.Min(total + unfolded[to], MaxUnfolded + 1L);
            unfolded[node] = total;
            state[node] = 2;
        }
        return unfolded[""] <= MaxUnfolded;
    }

    /// <summary>Counts objects and checks nesting (the root is depth 1).</summary>
    private static bool Size(JsonElement e, int depth, ref int objects)
    {
        switch (e.ValueKind)
        {
            case JsonValueKind.Object:
                if (depth > MaxDepth || ++objects > MaxNodes) return false;
                foreach (var p in e.EnumerateObject())
                    if (!Size(p.Value, depth + 1, ref objects)) return false;
                return true;
            case JsonValueKind.Array:
                if (depth > MaxDepth) return false;
                foreach (var item in e.EnumerateArray())
                    if (!Size(item, depth + 1, ref objects)) return false;
                return true;
            default:
                return true;
        }
    }

    private static string Child(string pointer, string token) => pointer + "/" + token.Replace("~", "~0").Replace("/", "~1");

    private static bool Collect(JsonElement schema, string pointer, Graph g, bool isRoot)
    {
        var children = new List<string>();
        g.Children[pointer] = children;
        if (schema.ValueKind is JsonValueKind.True or JsonValueKind.False) return true;
        if (schema.ValueKind != JsonValueKind.Object) return false;
        foreach (var p in schema.EnumerateObject())
        {
            var name = p.Name;
            var value = p.Value;
            if (Refused.Contains(name)) return false;
            if (!isRoot && name is "$id" or "$schema") return false;
            if (name == "$ref")
            {
                if (value.ValueKind != JsonValueKind.String) return false;
                g.Refs++;
                if (!g.RefTexts.TryGetValue(pointer, out var texts)) g.RefTexts[pointer] = texts = [];
                texts.Add(value.GetString()!);
            }
            else if (name == "$anchor")
            {
                if (value.ValueKind != JsonValueKind.String || !g.Anchors.TryAdd(value.GetString()!, pointer)) return false;
            }
            else if (OneSchema.Contains(name))
            {
                if (value.ValueKind == JsonValueKind.Array)
                {
                    var at = Child(pointer, name);
                    var i = 0;
                    foreach (var item in value.EnumerateArray())
                    {
                        var c = Child(at, (i++).ToString(System.Globalization.CultureInfo.InvariantCulture));
                        children.Add(c);
                        if (!Collect(item, c, g, false)) return false;
                    }
                }
                else
                {
                    var c = Child(pointer, name);
                    children.Add(c);
                    if (!Collect(value, c, g, false)) return false;
                }
            }
            else if (SchemaArrays.Contains(name))
            {
                if (value.ValueKind != JsonValueKind.Array) return false;
                var at = Child(pointer, name);
                var i = 0;
                foreach (var item in value.EnumerateArray())
                {
                    var c = Child(at, (i++).ToString(System.Globalization.CultureInfo.InvariantCulture));
                    children.Add(c);
                    if (!Collect(item, c, g, false)) return false;
                }
            }
            else if (SchemaMaps.Contains(name))
            {
                if (value.ValueKind != JsonValueKind.Object) return false;
                var at = Child(pointer, name);
                foreach (var entry in value.EnumerateObject())
                {
                    var c = Child(at, entry.Name);
                    children.Add(c);
                    if (!Collect(entry.Value, c, g, false)) return false;
                }
            }
        }
        return true;
    }

    /// <summary>The schema a reference points at (its pointer), or null when it is not one of the file's.</summary>
    private static string? Resolve(string text, Graph g)
    {
        if (!text.StartsWith('#')) return null;
        var fragment = text[1..];
        if (fragment.Length == 0) return "";
        string decoded;
        try
        {
            decoded = Uri.UnescapeDataString(fragment);
        }
        catch (UriFormatException)
        {
            return null;
        }
        if (decoded[0] != '/') return g.Anchors.GetValueOrDefault(decoded);
        // Re-encode each token the way Collect names schemas.
        var pointer = string.Concat(decoded.Split('/').Skip(1)
            .Select(t => "/" + t.Replace("~1", "/").Replace("~0", "~").Replace("~", "~0").Replace("/", "~1")));
        return g.Children.ContainsKey(pointer) ? pointer : null;
    }
}
