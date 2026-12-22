using System.Text.Json.Nodes;
using K = Bytelog.Api.Editor.EditorFeatureKeys;

namespace Bytelog.Api.Editor;

/// <summary>
/// A validated document (<see cref="Docs.DocRules"/>'s canonical form) against the features its context
/// has (<see cref="EditorPolicy"/>). The first feature it uses that is not there is the error, in reading
/// order: <c>editor.not_allowed|&lt;key&gt;|&lt;path&gt;</c>, the path being the row (columns), the block,
/// the text run, the caption, <c>refs</c> (the reference list) or <c>thumbnail</c>.
/// Whether a plugin's block fits the plugin is <see cref="Extensions.PluginDocCheck"/>'s question.
/// </summary>
public static class EditorDocCheck
{
    private static readonly (string Mark, string Key)[] Marks =
    [
        ("b", K.Bold), ("i", K.Italic), ("u", K.Underline), ("s", K.Strike), ("code", K.InlineCode),
    ];

    /// <param name="allowImages">
    /// False for people without an account: pictures stay members' even where the context has them.
    /// Refused as <c>guestbook.image|&lt;path&gt;</c> in the guestbook, as not allowed elsewhere.
    /// </param>
    /// <returns>An error code for the "body" field, or null when the document uses only what it may.</returns>
    public static string? Check(JsonObject doc, string context, EditorPolicy policy, bool allowImages = true)
    {
        string? Deny(string key, string path) => policy.Allows(context, key) ? null : NotAllowed(key, path);

        var rows = doc["rows"] as JsonArray ?? [];
        for (var r = 0; r < rows.Count; r++)
        {
            var rowPath = $"rows[{r}]";
            if (rows[r] is not JsonObject row || row["blocks"] is not JsonArray blocks) return $"doc.invalid|{rowPath}";
            if ((blocks.Count > 1 || row.ContainsKey("widths") || row.ContainsKey("spans")) && Deny(K.Columns, rowPath) is { } layout)
                return layout;
            for (var b = 0; b < blocks.Count; b++)
            {
                var path = $"{rowPath}.blocks[{b}]";
                if (blocks[b] is not JsonObject block) return $"doc.invalid|{path}";
                if (Block(block, path, context, policy, allowImages) is { } error) return error;
            }
        }
        if (doc["refs"] is JsonArray { Count: > 0 } && Deny(K.Cite, "refs") is { } refs) return refs;
        if (doc.ContainsKey("thumbnail") && context != EditorContexts.Post) return NotAllowed(K.Thumbnail, "thumbnail");
        return null;
    }

    public static string NotAllowed(string key, string path) => $"editor.not_allowed|{key}|{path}";

    private static string? Block(JsonObject block, string path, string context, EditorPolicy policy, bool allowImages)
    {
        string? Deny(string key) => policy.Allows(context, key) ? null : NotAllowed(key, path);
        string? Text(string field) => Inlines(block[field] as JsonArray, $"{path}.{field}", context, policy);
        string? Caption()
        {
            if (block["caption"] is not JsonArray { Count: > 0 } caption) return null;
            if (!policy.Allows(context, K.Caption)) return NotAllowed(K.Caption, path + ".caption");
            return Inlines(caption, path + ".caption", context, policy);
        }

        var type = block["type"] is JsonValue tv && tv.TryGetValue<string>(out var t) ? t : "";
        switch (type)
        {
            case "paragraph":
                return Text("text");
            case "heading":
                return Deny(K.Heading) ?? Text("text");
            case "quote":
                return Deny(K.Quote) ?? Text("text");
            case "list":
            {
                if (Deny(K.List) is { } e) return e;
                var items = block["items"] as JsonArray ?? [];
                for (var i = 0; i < items.Count; i++)
                    if (Inlines(items[i] as JsonArray, $"{path}.items[{i}]", context, policy) is { } item) return item;
                return null;
            }
            case "divider":
                return Deny(K.Divider);
            case "code":
            {
                var git = block["source"] is JsonObject src && src["kind"] is JsonValue kv && kv.TryGetValue<string>(out var kind) && kind == "git";
                return Deny(git ? K.Embed : K.Code) ?? Caption();
            }
            case "table":
            {
                if (Deny(K.Table) is { } e) return e;
                var cells = block["cells"] as JsonArray ?? [];
                for (var r = 0; r < cells.Count; r++)
                {
                    var row = cells[r] as JsonArray ?? [];
                    for (var c = 0; c < row.Count; c++)
                    {
                        if (row[c] is not JsonObject cell) continue;   // covered by a merged cell
                        if (Inlines(cell["text"] as JsonArray, $"{path}.cells[{r}][{c}].text", context, policy) is { } inCell) return inCell;
                    }
                }
                return Caption();
            }
            case "math":
                return Deny(K.Math);
            case "image":
                if (Deny(K.Image) is { } image) return image;
                if (!allowImages) return context == EditorContexts.Guestbook ? $"guestbook.image|{path}" : NotAllowed(K.Image, path);
                return Caption();
            case "video":
                return Deny(K.Video) ?? Caption();
            case "file":
                return Deny(K.File);
            case "link":
                return Deny(K.LinkCard);
            case "plugin":
            {
                var id = block["plugin"] is JsonValue pv && pv.TryGetValue<string>(out var p) ? p : "";
                return Deny(K.Plugin(id));
            }
            default:
                return $"doc.block_type|{path}.type";
        }
    }

    /// <summary>Runs of text: marks, links and notes on them, citations among them. Line breaks and text are always fine.</summary>
    private static string? Inlines(JsonArray? runs, string path, string context, EditorPolicy policy)
    {
        if (runs is null) return null;
        for (var i = 0; i < runs.Count; i++)
        {
            if (runs[i] is not JsonObject run) continue;
            var p = $"{path}[{i}]";
            string? Deny(string key) => policy.Allows(context, key) ? null : NotAllowed(key, p);
            if (run.ContainsKey("ref") && Deny(K.Cite) is { } cite) return cite;
            foreach (var (mark, key) in Marks)
                if (run.ContainsKey(mark) && Deny(key) is { } marked) return marked;
            if (run.ContainsKey("href") && Deny(K.Link) is { } link) return link;
            if (run.ContainsKey("note") && Deny(K.Note) is { } note) return note;
        }
        return null;
    }
}
