using System.Text;
using System.Text.Json.Nodes;

namespace Bytelog.Api.Docs;

/// <summary>
/// The plain text of a document, by the same rules as <c>docText</c> in frontend/src/lib/doc/schema.ts:
/// blocks in reading order (rows top to bottom, blocks left to right), one paragraph each, blank
/// lines between; code blocks give their code, file blocks their file name, other blocks the text
/// of their runs (list items, table cells and captions each a paragraph). Citations add nothing,
/// line breaks become newlines. Used for search, excerpts, descriptions and revision diffs.
/// </summary>
public static class DocText
{
    /// <summary>The text of a validated document (see <see cref="DocRules"/>).</summary>
    public static string Of(JsonObject doc)
    {
        var parts = new List<string>();
        foreach (var block in Blocks(doc))
        {
            var type = block["type"]?.GetValue<string>();
            if (type == "code") parts.Add(block["code"]?.GetValue<string>() ?? "");
            else if (type == "file") parts.Add(block["file"]?["name"]?.GetValue<string>() ?? "");
            else if (type == "math") parts.Add(block["tex"]?.GetValue<string>() ?? "");
            else if (type == "plugin")
            {
                // A plugin block reads as its fallback text, one paragraph.
                var t = Trim(block["fallback"] is JsonValue fv && fv.TryGetValue<string>(out var f) ? f : "");
                if (t.Length > 0) parts.Add(t);
            }
            else if (type == "link")
                parts.Add(string.Join("\n", new[] { "title", "description", "url" }
                    .Select(k => block[k] is JsonValue v && v.TryGetValue<string>(out var x) ? x : "").Where(x => x.Length > 0)));
            else
                foreach (var runs in Inlines(block))
                {
                    var t = Trim(InlineText(runs));
                    if (t.Length > 0) parts.Add(t);
                }
        }
        return string.Join("\n\n", parts);
    }

    /// <summary>
    /// The document's prose: the text of its paragraphs, lists and quotes, in reading order, one
    /// paragraph each. Headings, tables, captions, code, equations, files and link cards are left out:
    /// a post's excerpt in lists reads like the start of the post, not like its outline or its data.
    /// </summary>
    public static string Prose(JsonObject doc)
    {
        var parts = new List<string>();
        foreach (var block in Blocks(doc))
        {
            if (block["type"]?.GetValue<string>() is not ("paragraph" or "list" or "quote")) continue;
            foreach (var runs in Inlines(block))
            {
                var t = Trim(InlineText(runs));
                if (t.Length > 0) parts.Add(t);
            }
        }
        return string.Join("\n\n", parts);
    }

    /// <summary>
    /// A list's excerpt of a stored document (its JSON): the start of its <see cref="Prose"/>, at most
    /// <paramref name="max"/> characters, never cutting a surrogate pair. "" when it isn't a document.
    /// </summary>
    public static string Excerpt(string? json, int max)
    {
        if (string.IsNullOrEmpty(json)) return "";
        string prose;
        try
        {
            prose = JsonNode.Parse(json) is JsonObject o ? Prose(o) : "";
        }
        catch (Exception e) when (e is System.Text.Json.JsonException or InvalidOperationException)
        {
            return "";
        }
        if (prose.Length <= max) return prose;
        var cut = char.IsHighSurrogate(prose[max - 1]) ? max - 1 : max;
        return prose[..cut];
    }

    /// <summary>Parses and returns the text, or "" when <paramref name="json"/> is not a document object.</summary>
    public static string Of(string json)
    {
        try
        {
            return JsonNode.Parse(json) is JsonObject o ? Of(o) : "";
        }
        catch (System.Text.Json.JsonException)
        {
            return "";
        }
        catch (InvalidOperationException)
        {
            return "";
        }
    }

    public static IEnumerable<JsonObject> Blocks(JsonObject doc)
    {
        if (doc["rows"] is not JsonArray rows) yield break;
        foreach (var row in rows)
            if (row?["blocks"] is JsonArray blocks)
                foreach (var b in blocks)
                    if (b is JsonObject o) yield return o;
    }

    /// <summary>Inline arrays of a block in reading order, as <c>inlinesOf</c>.</summary>
    public static IEnumerable<JsonArray> Inlines(JsonObject block)
    {
        switch (block["type"]?.GetValue<string>())
        {
            case "paragraph" or "heading" or "quote":
                if (block["text"] is JsonArray t) yield return t;
                break;
            case "list":
                if (block["items"] is JsonArray items)
                    foreach (var i in items) if (i is JsonArray a) yield return a;
                break;
            case "table":
                if (block["cells"] is JsonArray rows)
                    foreach (var r in rows)
                        if (r is JsonArray cells)
                            foreach (var c in cells) if (c is JsonObject cell && cell["text"] is JsonArray a) yield return a;
                if (block["caption"] is JsonArray tcap) yield return tcap;
                break;
            case "image" or "video" or "code":
                if (block["caption"] is JsonArray cap) yield return cap;
                break;
        }
    }

    public static string InlineText(JsonArray runs)
    {
        var sb = new StringBuilder();
        foreach (var x in runs)
        {
            if (x is not JsonObject o) continue;
            if (o["t"] is JsonValue t && t.TryGetValue<string>(out var s)) sb.Append(s);
            else if (o.ContainsKey("br")) sb.Append('\n');
        }
        return sb.ToString();
    }

    /// <summary>
    /// The post's thumbnail, as <c>thumbnailBlock</c>: the chosen image or video block if it is still
    /// there (a video only with a poster), else the first image, else the first video with a poster.
    /// </summary>
    public static JsonObject? ThumbnailBlock(JsonObject doc)
    {
        var chosen = doc["thumbnail"] is JsonValue v && v.TryGetValue<string>(out var id) ? id : null;
        JsonObject? firstImage = null, firstVideo = null;
        foreach (var b in Blocks(doc))
        {
            var type = b["type"]?.GetValue<string>();
            var usable = type == "image" || (type == "video" && b["poster"] is JsonObject p && (p["file"] is not null || p["preview"] is not null));
            if (!usable) continue;
            if (chosen is not null && b["id"]?.GetValue<string>() == chosen) return b;
            if (type == "image") firstImage ??= b;
            else firstVideo ??= b;
        }
        return firstImage ?? firstVideo;
    }

    /// <summary>
    /// The text stored for search and excerpts: the document's text, or for a photo post without
    /// any (no caption) the image's alt text, so lists still have something to say.
    /// </summary>
    public static string Searchable(JsonObject doc, string text)
    {
        if (text.Length > 0) return text;
        var image = Blocks(doc).FirstOrDefault(b => b["type"]?.GetValue<string>() == "image");
        return image?["alt"]?.GetValue<string>() ?? "";
    }

    /// <summary>
    /// What a body is, as <c>docShape</c>: "text" when any paragraph, heading, list or quote has text
    /// (or a plugin's block has fallback text);
    /// otherwise "image" or "video" when that is the one block left (empty text blocks aside); else "empty".
    /// </summary>
    public static string Shape(JsonObject doc)
    {
        static bool Textual(JsonObject b) => b["type"]?.GetValue<string>() is "paragraph" or "heading" or "list" or "quote";
        static bool HasText(JsonObject b) => Inlines(b).Any(r => Trim(InlineText(r)).Length > 0);
        var blocks = Blocks(doc).ToList();
        // A plugin's block with text counts as text (its fallback is what search and feeds show).
        static bool PluginText(JsonObject b) => b["type"]?.GetValue<string>() == "plugin"
            && b["fallback"] is JsonValue f && f.TryGetValue<string>(out var t) && t.Trim().Length > 0;
        if (blocks.Any(b => (Textual(b) && HasText(b)) || PluginText(b))) return "text";
        var meaningful = blocks.Where(b => !Textual(b)).ToList();
        var only = meaningful.Count == 1 ? meaningful[0]["type"]?.GetValue<string>() : null;
        return only is "image" or "video" ? only : "empty";
    }

    /// <summary>String.prototype.trim: white space and line terminators (BOM included) at both ends.</summary>
    private static string Trim(string s) => s.Trim().Trim('\uFEFF').Trim();
}
