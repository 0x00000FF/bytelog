using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Json.Schema;

namespace Bytelog.Api.Extensions;

/// <summary>
/// A plugin block's data schema: JSON Schema draft 2020-12 (JsonSchema.Net). Each schema is built in
/// its own registry, so one package's <c>$id</c> never meets another's, and nothing is ever fetched:
/// a <c>$ref</c> that leaves the file (and the standard meta-schemas) makes the schema invalid.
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
            // References stay in the file (nothing is fetched), and those by JSON pointer point at something.
            if (!ReferencesResolve(root, root)) return null;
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

    private static readonly string[] RefKeywords = ["$ref", "$dynamicRef"];

    /// <summary>
    /// Every <c>$ref</c> and <c>$dynamicRef</c> under <paramref name="node"/> is a fragment of this file:
    /// an anchor ("#name"), or a JSON pointer ("#/…") that finds a value from the root.
    /// </summary>
    private static bool ReferencesResolve(JsonElement node, JsonElement root)
    {
        switch (node.ValueKind)
        {
            case JsonValueKind.Object:
                foreach (var p in node.EnumerateObject())
                {
                    if (RefKeywords.Contains(p.Name) && p.Value.ValueKind == JsonValueKind.String)
                    {
                        var target = p.Value.GetString()!;
                        if (!target.StartsWith('#')) return false;
                        if (target.Length > 1 && target[1] == '/' && !Points(root, target[1..])) return false;
                        continue;
                    }
                    if (!ReferencesResolve(p.Value, root)) return false;
                }
                return true;
            case JsonValueKind.Array:
                foreach (var item in node.EnumerateArray())
                    if (!ReferencesResolve(item, root)) return false;
                return true;
            default:
                return true;
        }
    }

    /// <summary>Whether a JSON pointer ("/a/0/b", percent-encoded as in a URI fragment) finds a value.</summary>
    private static bool Points(JsonElement root, string pointer)
    {
        var at = root;
        foreach (var raw in Uri.UnescapeDataString(pointer).Split('/').Skip(1))
        {
            var token = raw.Replace("~1", "/").Replace("~0", "~");
            if (at.ValueKind == JsonValueKind.Object && at.TryGetProperty(token, out var next)) at = next;
            else if (at.ValueKind == JsonValueKind.Array && int.TryParse(token, System.Globalization.NumberStyles.None,
                         System.Globalization.CultureInfo.InvariantCulture, out var i) && i < at.GetArrayLength()) at = at[i];
            else return false;
        }
        return true;
    }

    /// <summary>Whether a block's data satisfies its schema.</summary>
    public static bool IsValid(JsonSchema schema, JsonNode data)
    {
        try
        {
            using var doc = JsonDocument.Parse(data.ToJsonString());
            return schema.Evaluate(doc.RootElement, new EvaluationOptions { OutputFormat = OutputFormat.Flag }).IsValid;
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            return false;
        }
    }
}
