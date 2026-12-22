using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Bytelog.Api.Entries;

namespace Bytelog.Api.Docs;

/// <summary>Body formats of an entry: plain text, or a block document (posts, comments and the guestbook alike).</summary>
public static class BodyFormats
{
    public const string Text = "text";
    public const string Doc = "doc";

    public static bool TryParse(string? raw, out string format)
    {
        format = string.IsNullOrWhiteSpace(raw) ? Text : raw.Trim().ToLowerInvariant();
        return format is Text or Doc;
    }
}

/// <summary>A file a document points at, as validated (plain posts only: protected documents are never seen here).</summary>
/// <param name="Path">Where in the document it is, for error messages.</param>
/// <param name="Image">Shown as an image (an image block, a video's poster): the upload must be a raster image.</param>
public sealed record DocFile(Guid Id, string Sha256, long Size, string Path, bool Image = false);

/// <summary>A plugin block of a document: which plugin and block, and its data (as validated).</summary>
/// <param name="Path">Where in the document it is, for error messages.</param>
public sealed record DocPlugin(string Plugin, string Block, JsonObject Data, string Path);

/// <summary>A validated, normalized document.</summary>
/// <param name="Json">The canonical JSON: unknown fields dropped, strings normalized, one row (and one reference) per line.</param>
/// <param name="Text">Its plain text (<see cref="DocText"/>).</param>
/// <param name="Files">Every file it shows, in reading order (an id may repeat).</param>
/// <param name="BlockCount">Blocks in all rows.</param>
/// <param name="Shape">"text", "image", "video" or "empty" (<see cref="DocText.Shape"/>).</param>
/// <param name="PreviewImages">Link-preview image ids it shows (video posters of embeds), to check they exist.</param>
/// <param name="Plugins">Its plugin blocks, for <see cref="Extensions.PluginDocCheck"/>.</param>
public sealed record ValidDoc(JsonObject Root, string Json, string Text, IReadOnlyList<DocFile> Files, int BlockCount, string Shape,
    IReadOnlyList<(Guid Id, string Path)> PreviewImages, IReadOnlyList<DocPlugin>? Plugins = null)
{
    /// <summary>The post's thumbnail block (<see cref="DocText.ThumbnailBlock"/>), or null.</summary>
    public JsonObject? Thumbnail => DocText.ThumbnailBlock(Root);
}

/// <summary>
/// Validates a post document (format "doc", version 1) as frontend/src/lib/doc/schema.ts describes
/// it, and normalizes it. Errors are codes ("doc.…|arg") for the client's error packs; the first
/// problem found wins, with the JSON path of the offending value as the argument where it helps.
/// </summary>
public static partial class DocRules
{
    public const int Version = 1;
    public const int MaxBlocksPerRow = 3;
    public const int MaxRows = 2000;
    public const int MaxRefs = 500;
    public const int MaxArchiveEntries = 5000;
    public const int MaxDocJsonBytes = 2 * 1024 * 1024;
    public const int MaxTableCells = 2000;

    /// <summary>Files one document may show (images, videos, downloads); posts without documents keep <see cref="EntryRules.MaxFiles"/>.</summary>
    public const int MaxFiles = 200;
    public const int MaxIdLength = 64;
    public const int MaxUrlLength = EntryRules.MaxUrlLength;
    public const int MaxFileNameLength = 255;
    public const int MaxContentTypeLength = 255;
    public const int MaxAltLength = 1000;
    public const int MaxRefTitleLength = 500;
    public const int MaxRefNoteLength = 2000;
    /// <summary>A side note on a span of text (shown on hover or tap), one line.</summary>
    public const int MaxNoteLength = 1000;
    /// <summary>An image's shown width: a whole percentage of its column (left out: its own size).</summary>
    public const int MinImageSize = 10, MaxImageSize = 100;
    public const int MaxArchivePathLength = 1024;
    public const int MaxLanguageLength = 40;
    public const long MaxDimension = 100_000;

    private sealed class Invalid(string code) : Exception(code)
    {
        public string Code { get; } = code;
    }

    private static Invalid Fail(string code, string path) => new(path.Length == 0 ? code : $"{code}|{path}");

    /// <summary>Parses, validates and normalizes a document body.</summary>
    public static bool TryValidate(string? body, out ValidDoc doc, out string error)
    {
        doc = null!;
        error = "";
        if (string.IsNullOrEmpty(body)) { error = "doc.invalid"; return false; }
        if (Encoding.UTF8.GetByteCount(body) > MaxDocJsonBytes) { error = $"doc.too_large|{MaxDocJsonBytes / (1024 * 1024)}"; return false; }

        JsonNode? node;
        try
        {
            node = JsonNode.Parse(body, documentOptions: new JsonDocumentOptions { MaxDepth = 32 });
        }
        catch (JsonException)
        {
            error = "doc.invalid";
            return false;
        }

        try
        {
            var state = new State();
            var root = Doc(node, state);
            var json = Canonical(root);
            if (Encoding.UTF8.GetByteCount(json) > MaxDocJsonBytes) throw new Invalid($"doc.too_large|{MaxDocJsonBytes / (1024 * 1024)}");
            doc = new ValidDoc(root, json, DocText.Of(root), state.Files, state.Blocks, DocText.Shape(root), state.Previews, state.Plugins);
            return true;
        }
        catch (Invalid e)
        {
            error = e.Code;
            return false;
        }
    }

    /// <summary>Validates a document that is already a node (e.g. a translation rebuilt from a valid source).</summary>
    public static bool TryValidate(JsonObject root, out ValidDoc doc, out string error) =>
        TryValidate(root.ToJsonString(), out doc, out error);

    private sealed class State
    {
        public readonly HashSet<string> RowIds = new(StringComparer.Ordinal);
        public readonly HashSet<string> BlockIds = new(StringComparer.Ordinal);
        public HashSet<string> RefIds = new(StringComparer.Ordinal);
        public readonly List<DocFile> Files = [];
        public readonly List<(Guid, string)> Previews = [];
        public readonly List<DocPlugin> Plugins = [];
        /// <summary>The plugin blocks' data, serialized, in all.</summary>
        public long PluginDataBytes;
        /// <summary>Blocks that may be the thumbnail: images, and videos with a poster.</summary>
        public readonly HashSet<string> ThumbnailIds = new(StringComparer.Ordinal);
        public int Blocks;
    }

    // ---- document ---------------------------------------------------------------------------

    private static JsonObject Doc(JsonNode? node, State s)
    {
        var o = Obj(node, "");
        if (o["v"] is not JsonValue v || !v.TryGetValue<JsonElement>(out var ve) || ve.ValueKind != JsonValueKind.Number
            || !ve.TryGetInt32(out var version) || version != Version)
            throw Fail("doc.version", "");

        // References first: citations in the text must point at one.
        var refsIn = o["refs"] is null ? new JsonArray() : Arr(o["refs"], "refs");
        if (refsIn.Count > MaxRefs) throw new Invalid($"doc.too_many_refs|{MaxRefs}");
        var refs = new JsonArray();
        for (var i = 0; i < refsIn.Count; i++) refs.Add(Ref(refsIn[i], $"refs[{i}]", s));

        var rowsIn = Arr(o["rows"], "rows");
        if (rowsIn.Count > MaxRows) throw new Invalid($"doc.too_many_rows|{MaxRows}");
        var rows = new JsonArray();
        for (var i = 0; i < rowsIn.Count; i++) rows.Add(Row(rowsIn[i], $"rows[{i}]", s));
        if (!LayoutIsValid(rows)) throw new Invalid("doc.invalid|layout");

        var doc = new JsonObject { ["v"] = Version, ["rows"] = rows, ["refs"] = refs };
        if (o["thumbnail"] is { } th)
        {
            var id = Str(th, "thumbnail");
            if (!s.ThumbnailIds.Contains(id)) throw Fail("doc.thumbnail", "thumbnail");
            doc["thumbnail"] = id;
        }
        return doc;
    }

    private static JsonObject Row(JsonNode? node, string path, State s)
    {
        var o = Obj(node, path);
        var id = Id(o["id"], path + ".id");
        if (!s.RowIds.Add(id)) throw Fail("doc.id", path + ".id");

        var blocksIn = Arr(o["blocks"], path + ".blocks");
        if (blocksIn.Count is 0 or > MaxBlocksPerRow) throw Fail("doc.row_blocks", path + ".blocks");
        var blocks = new JsonArray();
        for (var i = 0; i < blocksIn.Count; i++) blocks.Add(Block(blocksIn[i], $"{path}.blocks[{i}]", s));

        var row = new JsonObject { ["id"] = id, ["blocks"] = blocks };
        if (o["widths"] is { } w)
        {
            var widthsIn = Arr(w, path + ".widths");
            if (widthsIn.Count != blocksIn.Count) throw Fail("doc.widths", path + ".widths");
            var widths = new JsonArray();
            double sum = 0;
            for (var i = 0; i < widthsIn.Count; i++)
            {
                var f = Number(widthsIn[i], $"{path}.widths[{i}]");
                if (!(f > 0 && f <= 1) || double.IsNaN(f)) throw Fail("doc.widths", path + ".widths");
                sum += f;
                widths.Add(Math.Round(f, 4));
            }
            if (Math.Abs(sum - 1) > 0.01) throw Fail("doc.widths", path + ".widths");
            row["widths"] = widths;
        }
        if (o["spans"] is { } sp)
        {
            var spansIn = Arr(sp, path + ".spans");
            var spans = new JsonArray();
            for (var i = 0; i < spansIn.Count; i++)
            {
                if (spansIn[i] is not JsonValue v || !v.TryGetValue<JsonElement>(out var e) || e.ValueKind != JsonValueKind.Number
                    || !e.TryGetInt32(out var n))
                    throw new Invalid("doc.invalid|layout");
                spans.Add(n);
            }
            row["spans"] = spans;
        }
        return row;
    }

    public const int MaxRowSpan = 8;

    /// <summary>
    /// The rows tie together into grids exactly as <c>layoutGroups</c> in schema.ts allows: a group's
    /// first row gives each block a span of 1 to <see cref="MaxRowSpan"/> rows (one per block); the
    /// rows it covers carry no spans or widths and hold exactly one block per free column, at least one.
    /// </summary>
    internal static bool LayoutIsValid(JsonArray rows)
    {
        var i = 0;
        while (i < rows.Count)
        {
            var first = rows[i]!.AsObject();
            var columns = first["blocks"]!.AsArray().Count;
            if (columns is < 1 or > MaxBlocksPerRow) return false;
            var spans = first["spans"] is JsonArray sa ? sa.Select(x => x!.GetValue<int>()).ToArray() : Enumerable.Repeat(1, columns).ToArray();
            if (spans.Length != columns || spans.Any(n => n is < 1 or > MaxRowSpan)) return false;
            var height = spans.Max();
            if (i + height > rows.Count) return false;
            for (var r = 1; r < height; r++)
            {
                var row = rows[i + r]!.AsObject();
                if (row.ContainsKey("spans") || row.ContainsKey("widths")) return false;
                var free = spans.Count(n => n <= r);
                if (free == 0 || row["blocks"]!.AsArray().Count != free) return false;
            }
            i += height;
        }
        return true;
    }

    // ---- blocks -----------------------------------------------------------------------------

    private static JsonObject Block(JsonNode? node, string path, State s)
    {
        var o = Obj(node, path);
        var id = Id(o["id"], path + ".id");
        if (!s.BlockIds.Add(id)) throw Fail("doc.id", path + ".id");
        var type = Str(o["type"], path + ".type");
        s.Blocks++;
        var b = new JsonObject { ["id"] = id, ["type"] = type };
        switch (type)
        {
            case "paragraph":
            case "quote":
                b["text"] = Inlines(o["text"], path + ".text", s);
                break;
            case "heading":
                if (o["level"] is not JsonValue lv || !lv.TryGetValue<JsonElement>(out var le) || le.ValueKind != JsonValueKind.Number
                    || !le.TryGetInt32(out var level) || level is < 2 or > 4)
                    throw Fail("doc.heading_level", path + ".level");
                b["level"] = level;
                b["text"] = Inlines(o["text"], path + ".text", s);
                break;
            case "list":
            {
                b["ordered"] = Bool(o["ordered"], path + ".ordered");
                var itemsIn = Arr(o["items"], path + ".items");
                if (itemsIn.Count == 0) throw Fail("doc.invalid", path + ".items");
                var items = new JsonArray();
                for (var i = 0; i < itemsIn.Count; i++) items.Add(Inlines(itemsIn[i], $"{path}.items[{i}]", s));
                b["items"] = items;
                break;
            }
            case "divider":
                break;
            case "table":
                Table(o, b, path, s);
                break;
            case "math":
            {
                if (o["tex"] is not JsonValue tv || !tv.TryGetValue<string>(out var tex)) throw Fail("doc.invalid", path + ".tex");
                tex = Clean(tex).Trim();
                if (Length(tex) > MaxTexLength) throw Fail("doc.too_long", path + ".tex");
                if (DefinesMacros(tex)) throw Fail("doc.math_macros", path + ".tex");
                b["tex"] = tex;
                if (Flag(o["numbered"], path + ".numbered")) b["numbered"] = true;
                break;
            }
            case "link":
            {
                var raw = Str(o["url"], path + ".url");
                if (!EntryRules.TryNormalizeUrl(raw, out var url)) throw Fail("doc.link", path + ".url");
                b["url"] = url;
                if (Plain(o["title"], path + ".title", MaxLinkTitleLength, required: false) is { Length: > 0 } lt) b["title"] = lt;
                if (Plain(o["description"], path + ".description", MaxLinkDescriptionLength, required: false) is { Length: > 0 } ld) b["description"] = ld;
                if (Plain(o["siteName"], path + ".siteName", MaxLinkSiteNameLength, required: false) is { Length: > 0 } ls) b["siteName"] = ls;
                if (o["image"] is { } img)
                {
                    var io = Obj(img, path + ".image");
                    var idText = Str(io["id"], path + ".image.id");
                    if (!Guid.TryParseExact(idText, "D", out var imageId) || imageId == Guid.Empty) throw Fail("doc.invalid", path + ".image.id");
                    var w = Integer(io["width"], path + ".image.width");
                    var h = Integer(io["height"], path + ".image.height");
                    if (w is < 1 or > MaxDimension || h is < 1 or > MaxDimension) throw Fail("doc.invalid", path + ".image");
                    b["image"] = new JsonObject { ["id"] = imageId.ToString("D"), ["width"] = w, ["height"] = h };
                }
                if (o["fetchedAt"] is { } fa)
                {
                    var at = Str(fa, path + ".fetchedAt");
                    if (at.Length > 40 || !DateTimeOffset.TryParse(at, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out _))
                        throw Fail("doc.invalid", path + ".fetchedAt");
                    b["fetchedAt"] = at;
                }
                break;
            }
            case "image":
            {
                b["file"] = File(o["file"], path + ".file", s, image: true);
                s.ThumbnailIds.Add(id);
                b["alt"] = Plain(o["alt"], path + ".alt", MaxAltLength, required: false) ?? "";
                if (o["caption"] is { } cap) b["caption"] = Inlines(cap, path + ".caption", s);
                foreach (var dim in new[] { "width", "height" })
                {
                    if (o[dim] is null) continue;
                    var n = Integer(o[dim], $"{path}.{dim}");
                    if (n is < 1 or > MaxDimension) throw Fail("doc.invalid", $"{path}.{dim}");
                    b[dim] = n;
                }
                if (o["exif"] is { } exif) b["exif"] = Exif(exif, path + ".exif");
                if (o["size"] is not null)
                {
                    var size = Integer(o["size"], path + ".size");
                    if (size is < MinImageSize or > MaxImageSize) throw Fail("doc.invalid", path + ".size");
                    b["size"] = size;
                }
                break;
            }
            case "video":
            {
                var src = Obj(o["source"], path + ".source");
                if (src["file"] is { } f && src["embed"] is null)
                {
                    b["source"] = new JsonObject { ["file"] = File(f, path + ".source.file", s) };
                }
                else if (src["embed"] is { } e && src["file"] is null)
                {
                    var eo = Obj(e, path + ".source.embed");
                    var provider = Str(eo["provider"], path + ".source.embed.provider");
                    var vid = Str(eo["id"], path + ".source.embed.id");
                    var ok = provider switch
                    {
                        "youtube" => YouTubeId().IsMatch(vid),
                        "vimeo" => VimeoId().IsMatch(vid),
                        _ => false,
                    };
                    if (!ok) throw Fail("doc.embed", path + ".source.embed");
                    b["source"] = new JsonObject { ["embed"] = new JsonObject { ["provider"] = provider, ["id"] = vid } };
                }
                else
                {
                    throw Fail("doc.invalid", path + ".source");
                }
                if (o["caption"] is { } cap) b["caption"] = Inlines(cap, path + ".caption", s);
                if (o["poster"] is { } po)
                {
                    var pp = Obj(po, path + ".poster");
                    var poster = new JsonObject();
                    if (pp["file"] is { } pf) poster["file"] = File(pf, path + ".poster.file", s, image: true);
                    if (pp["preview"] is { } pv)
                    {
                        var vo = Obj(pv, path + ".poster.preview");
                        var idText = Str(vo["id"], path + ".poster.preview.id");
                        if (!Guid.TryParseExact(idText, "D", out var pid) || pid == Guid.Empty) throw Fail("doc.invalid", path + ".poster.preview.id");
                        var w = Integer(vo["width"], path + ".poster.preview.width");
                        var h = Integer(vo["height"], path + ".poster.preview.height");
                        if (w is < 1 or > MaxDimension || h is < 1 or > MaxDimension) throw Fail("doc.invalid", path + ".poster.preview");
                        poster["preview"] = new JsonObject { ["id"] = pid.ToString("D"), ["width"] = w, ["height"] = h };
                        s.Previews.Add((pid, path + ".poster.preview"));
                    }
                    if (poster.Count > 0) { b["poster"] = poster; s.ThumbnailIds.Add(id); }
                }
                break;
            }
            case "code":
            {
                var lang = Str(o["language"], path + ".language");
                if (lang.Length > MaxLanguageLength || !LanguagePattern().IsMatch(lang)) throw Fail("doc.code_language", path + ".language");
                b["language"] = lang;
                if (o["code"] is not JsonValue cv || !cv.TryGetValue<string>(out var code)) throw Fail("doc.invalid", path + ".code");
                // Embedded lines keep their exact count; other code loses trailing newlines.
                b["code"] = o["lines"] is null ? Clean(code).TrimEnd('\n') : Clean(code);
                if (Plain(o["filename"], path + ".filename", MaxFileNameLength, required: false) is { Length: > 0 } fn) b["filename"] = fn;
                if (o["caption"] is { } ccap) b["caption"] = Inlines(ccap, path + ".caption", s);
                if (o["lines"] is { } ln)
                {
                    var lo = Obj(ln, path + ".lines");
                    var start = Integer(lo["start"], path + ".lines.start");
                    var end = Integer(lo["end"], path + ".lines.end");
                    var count = b["code"]!.GetValue<string>().Split('\n').Length;
                    if (start < 1 || end < start || end - start + 1 != count) throw Fail("doc.code_lines", path + ".lines");
                    b["lines"] = new JsonObject { ["start"] = start, ["end"] = end };
                }
                if (o["source"] is { } src) b["source"] = CodeSource(src, path + ".source", s);
                break;
            }
            case "file":
            {
                b["file"] = File(o["file"], path + ".file", s);
                if (o["archive"] is { } a) b["archive"] = Archive(a, path + ".archive");
                break;
            }
            case "plugin":
                Plugin(o, b, path, s);
                break;
            default:
                throw Fail("doc.block_type", path + ".type");
        }
        return b;
    }

    public const int MaxPluginDataBytes = 64 * 1024;
    public const int MaxPluginDataDepth = 16;
    public const int MaxPluginFallbackLength = 2000;
    public const int MaxPluginBlockVersion = 1000;
    /// <summary>Plugin blocks in one document ("doc.too_many|plugin" past it).</summary>
    public const int MaxPluginBlocks = 50;
    /// <summary>All plugin blocks' data of one document, serialized (the block that goes past it is "doc.plugin|….data").</summary>
    public const int MaxPluginDataTotalBytes = 256 * 1024;

    /// <summary>
    /// A block an editor plugin draws. Whether the plugin is installed and the data fits its schema is
    /// not known here (<see cref="Extensions.PluginDocCheck"/>); the data is kept exactly as sent.
    /// </summary>
    private static void Plugin(JsonObject o, JsonObject b, string path, State s)
    {
        if (o["plugin"] is not JsonValue pv || !pv.TryGetValue<string>(out var plugin) || !Extensions.ExtensionManifestReader.IsId(plugin))
            throw Fail("doc.plugin", path + ".plugin");
        if (o["block"] is not JsonValue bv || !bv.TryGetValue<string>(out var block) || !Extensions.ExtensionManifestReader.IsBlockName(block))
            throw Fail("doc.plugin", path + ".block");
        if (o["v"] is not JsonValue vv || !vv.TryGetValue<JsonElement>(out var ve) || ve.ValueKind != JsonValueKind.Number
            || !ve.TryGetInt32(out var version) || version is < 1 or > MaxPluginBlockVersion)
            throw Fail("doc.plugin", path + ".v");
        if (s.Plugins.Count >= MaxPluginBlocks) throw Fail("doc.too_many", "plugin");
        if (o["data"] is not JsonObject dataIn || Extensions.ExtensionManifestReader.Depth(dataIn) > MaxPluginDataDepth)
            throw Fail("doc.plugin", path + ".data");
        var dataBytes = Encoding.UTF8.GetByteCount(dataIn.ToJsonString(Compact));
        if (dataBytes > MaxPluginDataBytes || (s.PluginDataBytes += dataBytes) > MaxPluginDataTotalBytes)
            throw Fail("doc.plugin", path + ".data");
        var fallback = "";
        if (o["fallback"] is { } fb)
        {
            if (fb is not JsonValue fv || !fv.TryGetValue<string>(out var text)) throw Fail("doc.plugin", path + ".fallback");
            fallback = Text.PlainText.Normalize(text).Trim();
            if (Length(fallback) > MaxPluginFallbackLength) throw Fail("doc.plugin", path + ".fallback");
        }
        var data = (JsonObject)dataIn.DeepClone();
        b["plugin"] = plugin;
        b["block"] = block;
        b["v"] = version;
        b["data"] = data;
        b["fallback"] = fallback;
        s.Plugins.Add(new DocPlugin(plugin, block, (JsonObject)data.DeepClone(), path));
    }

    public const int MaxTableColumns = 26 * 2;
    public const int MaxFormulaLength = 500;
    public const int MaxTexLength = 5000;
    public const int MaxLinkTitleLength = 300;
    public const int MaxLinkDescriptionLength = 1000;
    public const int MaxLinkSiteNameLength = 200;
    public const int MaxDecimals = 20;
    private static readonly string[] Shades = ["gray", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"];

    /// <summary>
    /// A table on its full grid: every row has the same number of slots; a cell's rowSpan/colSpan
    /// covers slots inside the grid that are null, and every null slot is covered by exactly one cell.
    /// Formulas are kept as text (the page evaluates them).
    /// </summary>
    private static void Table(JsonObject o, JsonObject b, string path, State s)
    {
        var rowsIn = Arr(o["cells"], path + ".cells");
        if (rowsIn.Count == 0) throw Fail("doc.table", path + ".cells");
        var columns = -1;
        var grid = new List<JsonArray>();
        for (var r = 0; r < rowsIn.Count; r++)
        {
            var row = Arr(rowsIn[r], $"{path}.cells[{r}]");
            if (row.Count == 0 || (columns >= 0 && row.Count != columns)) throw Fail("doc.table", $"{path}.cells[{r}]");
            columns = row.Count;
            grid.Add(row);
        }
        if (columns > MaxTableColumns) throw new Invalid($"doc.too_many_columns|{MaxTableColumns}");
        if ((long)columns * grid.Count > MaxTableCells) throw new Invalid($"doc.too_many_cells|{MaxTableCells}");

        var covered = new bool[grid.Count, columns];
        var cells = new JsonArray();
        for (var r = 0; r < grid.Count; r++)
        {
            var row = new JsonArray();
            for (var c = 0; c < columns; c++)
            {
                var p = $"{path}.cells[{r}][{c}]";
                var slot = grid[r][c];
                if (slot is null)
                {
                    if (!covered[r, c]) throw Fail("doc.table", p);
                    row.Add(null);
                    continue;
                }
                if (covered[r, c]) throw Fail("doc.table", p);
                var cell = Cell(slot, p, s, out var rowSpan, out var colSpan);
                if (r + rowSpan > grid.Count || c + colSpan > columns) throw Fail("doc.table", p);
                for (var dr = 0; dr < rowSpan; dr++)
                    for (var dc = 0; dc < colSpan; dc++)
                    {
                        if (dr == 0 && dc == 0) continue;
                        if (grid[r + dr][c + dc] is not null || covered[r + dr, c + dc]) throw Fail("doc.table", p);
                        covered[r + dr, c + dc] = true;
                    }
                row.Add(cell);
            }
            cells.Add(row);
        }
        b["cells"] = cells;

        foreach (var (key, max) in new[] { ("headerRows", grid.Count), ("headerCols", columns) })
        {
            if (o[key] is null) continue;
            var n = Integer(o[key], $"{path}.{key}");
            if (n < 0 || n > max) throw Fail("doc.table", $"{path}.{key}");
            if (n > 0) b[key] = n;
        }
        if (o["colWidths"] is { } cw)
        {
            var widthsIn = Arr(cw, path + ".colWidths");
            if (widthsIn.Count != columns) throw Fail("doc.widths", path + ".colWidths");
            var widths = new JsonArray();
            double sum = 0;
            for (var i = 0; i < widthsIn.Count; i++)
            {
                var f = Number(widthsIn[i], $"{path}.colWidths[{i}]");
                if (!(f > 0 && f <= 1)) throw Fail("doc.widths", path + ".colWidths");
                sum += f;
                widths.Add(Math.Round(f, 4));
            }
            if (Math.Abs(sum - 1) > 0.01) throw Fail("doc.widths", path + ".colWidths");
            b["colWidths"] = widths;
        }
        if (o["style"] is { } st)
        {
            var so = Obj(st, path + ".style");
            var style = new JsonObject();
            if (Flag(so["striped"], path + ".style.striped")) style["striped"] = true;
            if (Flag(so["compact"], path + ".style.compact")) style["compact"] = true;
            if (so["headerBg"] is { } hb) style["headerBg"] = Shade(hb, path + ".style.headerBg");
            if (so["border"] is { } bd) style["border"] = Border(bd, path + ".style.border");
            if (so["frame"] is { } fr) style["frame"] = Border(fr, path + ".style.frame");
            if (style.Count > 0) b["style"] = style;
        }
        if (o["caption"] is { } cap) b["caption"] = Inlines(cap, path + ".caption", s);
    }

    private static JsonObject Cell(JsonNode node, string path, State s, out int rowSpan, out int colSpan)
    {
        var o = Obj(node, path);
        var cell = new JsonObject { ["text"] = Inlines(o["text"], path + ".text", s) };
        if (o["formula"] is { } f)
        {
            var formula = Text.PlainText.Normalize(Str(f, path + ".formula"), singleLine: true);
            if (formula.Length > MaxFormulaLength) throw Fail("doc.too_long", path + ".formula");
            if (formula.Length > 0) cell["formula"] = formula;
        }
        if (o["format"] is { } fmt)
        {
            var fo = Obj(fmt, path + ".format");
            var kind = Str(fo["kind"], path + ".format.kind");
            if (kind is not ("number" or "percent" or "currency")) throw Fail("doc.table", path + ".format.kind");
            var format = new JsonObject { ["kind"] = kind };
            if (fo["decimals"] is { } d)
            {
                var n = Integer(d, path + ".format.decimals");
                if (n is < 0 or > MaxDecimals) throw Fail("doc.table", path + ".format.decimals");
                format["decimals"] = n;
            }
            if (fo["currency"] is { } cur)
            {
                var code = Str(cur, path + ".format.currency");
                if (!CurrencyPattern().IsMatch(code)) throw Fail("doc.currency", path + ".format.currency");
                format["currency"] = code;
            }
            else if (kind == "currency") throw Fail("doc.currency", path + ".format.currency");
            if (fo["grouping"] is { } g) format["grouping"] = Bool(g, path + ".format.grouping");
            cell["format"] = format;
        }
        rowSpan = 1;
        colSpan = 1;
        foreach (var key in new[] { "rowSpan", "colSpan" })
        {
            if (o[key] is null) continue;
            var n = Integer(o[key], $"{path}.{key}");
            if (n is < 1 or > MaxTableCells) throw Fail("doc.table", $"{path}.{key}");
            if (key == "rowSpan") rowSpan = (int)n; else colSpan = (int)n;
            if (n > 1) cell[key] = n;
        }
        if (o["header"] is { } h && Bool(h, path + ".header")) cell["header"] = true;
        if (o["bg"] is { } bg) cell["bg"] = Shade(bg, path + ".bg");
        if (o["color"] is { } color) cell["color"] = Shade(color, path + ".color");
        if (o["align"] is { } al)
        {
            var a = Str(al, path + ".align");
            if (a is not ("left" or "center" or "right")) throw Fail("doc.table", path + ".align");
            cell["align"] = a;
        }
        if (o["vAlign"] is { } va)
        {
            var v = Str(va, path + ".vAlign");
            if (v is not ("top" or "middle" or "bottom")) throw Fail("doc.table", path + ".vAlign");
            cell["vAlign"] = v;
        }
        if (o["borders"] is { } bs)
        {
            var bo = Obj(bs, path + ".borders");
            var borders = new JsonObject();
            foreach (var side in new[] { "top", "right", "bottom", "left" })
                if (bo[side] is { } edge) borders[side] = Border(edge, $"{path}.borders.{side}");
            if (borders.Count > 0) cell["borders"] = borders;
        }
        return cell;
    }

    /// <summary>Where embedded code came from: a git host at a commit, or an uploaded file.</summary>
    private static JsonObject CodeSource(JsonNode node, string path, State s)
    {
        var o = Obj(node, path);
        var kind = Str(o["kind"], path + ".kind");
        if (kind == "file") return new JsonObject { ["kind"] = "file", ["file"] = File(o["file"], path + ".file", s) };
        if (kind != "git") throw Fail("doc.code_source", path + ".kind");
        var provider = Str(o["provider"], path + ".provider");
        if (provider is not ("github" or "gitlab" or "gitea" or "other")) throw Fail("doc.code_source", path + ".provider");
        var host = Str(o["host"], path + ".host").Trim().ToLowerInvariant();
        if (host.Length > 253 || Uri.CheckHostName(host) is not (UriHostNameType.Dns or UriHostNameType.IPv4 or UriHostNameType.IPv6))
            throw Fail("doc.code_source", path + ".host");
        string Segments(string key, int max)
        {
            var v = (Plain(o[key], $"{path}.{key}", max, required: false) ?? "").Trim('/');
            if (v.Length == 0 || v.Split('/').Any(seg => seg is "" or "." or "..") || v.Contains('\\')) throw Fail("doc.code_source", $"{path}.{key}");
            return v;
        }
        var repo = Segments("repo", 300);
        var file = Segments("path", 1000);
        var commit = Str(o["commit"], path + ".commit").Trim().ToLowerInvariant();
        if (provider == "other" ? commit.Length > 0 && !CommitPattern().IsMatch(commit) : !CommitPattern().IsMatch(commit))
            throw Fail("doc.code_source", path + ".commit");
        var url = Str(o["url"], path + ".url");
        if (!EntryRules.TryNormalizeUrl(url, out var normalized) || !normalized.StartsWith("https://", StringComparison.Ordinal))
            throw Fail("doc.code_source", path + ".url");
        var source = new JsonObject
        {
            ["kind"] = "git", ["provider"] = provider, ["host"] = host, ["repo"] = repo, ["path"] = file, ["commit"] = commit,
        };
        if (Plain(o["ref"], path + ".ref", 255, required: false) is { Length: > 0 } r) source["ref"] = r;
        source["url"] = normalized;
        return source;
    }

    /// <summary>A named shade or "#rrggbb" (lower-cased).</summary>
    private static string Shade(JsonNode node, string path)
    {
        var v = Str(node, path);
        if (Shades.Contains(v)) return v;
        return HexColorPattern().IsMatch(v) ? v.ToLowerInvariant() : throw Fail("doc.shade", path);
    }

    private static JsonObject Border(JsonNode node, string path)
    {
        var o = Obj(node, path);
        var style = Str(o["style"], path + ".style");
        if (style is not ("solid" or "dashed" or "dotted" or "double" or "none")) throw Fail("doc.border", path + ".style");
        var width = Integer(o["width"], path + ".width");
        if (width is < 1 or > 3) throw Fail("doc.border", path + ".width");
        var border = new JsonObject { ["style"] = style, ["width"] = width };
        if (o["color"] is { } c) border["color"] = Shade(c, path + ".color");
        return border;
    }

    private static JsonObject File(JsonNode? node, string path, State s, bool image = false)
    {
        var o = Obj(node, path);
        if (o.ContainsKey("key") || o.ContainsKey("iv")) throw Fail("doc.file_key", path);
        var idText = Str(o["id"], path + ".id");
        if (!Guid.TryParseExact(idText, "D", out var id) || id == Guid.Empty) throw Fail("doc.file", path + ".id");
        var name = Plain(o["name"], path + ".name", MaxFileNameLength, required: true)!;
        var type = Plain(o["type"], path + ".type", MaxContentTypeLength, required: false) ?? "";
        var size = Integer(o["size"], path + ".size");
        if (size < 0) throw Fail("doc.invalid", path + ".size");
        var sha = Str(o["sha256"], path + ".sha256");
        if (!Sha256Pattern().IsMatch(sha)) throw Fail("doc.sha256", path + ".sha256");
        sha = sha.ToLowerInvariant();
        s.Files.Add(new DocFile(id, sha, size, path, image));
        return new JsonObject { ["id"] = id.ToString("D"), ["name"] = name, ["type"] = type, ["size"] = size, ["sha256"] = sha };
    }

    public const int MaxExifTextLength = 100;

    /// <summary>The few EXIF fields a photo shows. Anything else (GPS above all) is dropped.</summary>
    private static JsonObject Exif(JsonNode? node, string path)
    {
        var o = Obj(node, path);
        var x = new JsonObject();
        foreach (var key in new[] { "make", "model", "lens" })
            if (Plain(o[key], $"{path}.{key}", MaxExifTextLength, required: false) is { Length: > 0 } v) x[key] = v;
        foreach (var (key, max) in new[] { ("focalLength", 10_000.0), ("fNumber", 1_000.0), ("exposureTime", 100_000.0), ("iso", 10_000_000.0) })
        {
            if (o[key] is null) continue;
            var n = Number(o[key], $"{path}.{key}");
            if (!(n > 0 && n <= max)) throw Fail("doc.exif", $"{path}.{key}");
            x[key] = key == "iso" ? Math.Round(n) : n;
        }
        if (o["takenAt"] is { } at)
        {
            var t = Str(at, path + ".takenAt").Trim();
            if (t.Length > 0)
            {
                if (!TakenAtPattern().IsMatch(t)) throw Fail("doc.exif", path + ".takenAt");
                x["takenAt"] = t;
            }
        }
        return x;
    }

    private static JsonObject Archive(JsonNode? node, string path)
    {
        var o = Obj(node, path);
        var format = Str(o["format"], path + ".format");
        if (format is not ("zip" or "tar" or "tar.gz")) throw Fail("doc.archive", path + ".format");
        var entriesIn = Arr(o["entries"], path + ".entries");
        if (entriesIn.Count > MaxArchiveEntries) throw new Invalid($"doc.archive_too_large|{MaxArchiveEntries}");
        var entries = new JsonArray();
        for (var i = 0; i < entriesIn.Count; i++)
        {
            var p = $"{path}.entries[{i}]";
            var e = Obj(entriesIn[i], p);
            var name = Plain(e["path"], p + ".path", MaxArchivePathLength, required: true)!;
            var size = Integer(e["size"], p + ".size");
            if (size < 0) throw Fail("doc.archive", p + ".size");
            var entry = new JsonObject { ["path"] = name, ["size"] = size };
            if (Flag(e["dir"], p + ".dir")) entry["dir"] = true;
            entries.Add(entry);
        }
        var total = Integer(o["totalEntries"], path + ".totalEntries");
        var totalSize = Integer(o["totalSize"], path + ".totalSize");
        if (total < entriesIn.Count || totalSize < 0) throw Fail("doc.archive", path);
        var archive = new JsonObject { ["format"] = format, ["entries"] = entries };
        if (Flag(o["truncated"], path + ".truncated")) archive["truncated"] = true;
        archive["totalEntries"] = total;
        archive["totalSize"] = totalSize;
        return archive;
    }

    private static JsonObject Ref(JsonNode? node, string path, State s)
    {
        var o = Obj(node, path);
        var id = Id(o["id"], path + ".id");
        if (!s.RefIds.Add(id)) throw Fail("doc.id", path + ".id");
        var r = new JsonObject { ["id"] = id };
        // Left out (or "web"): a web page; fields of another kind are dropped.
        var kind = o["kind"] is null ? "web" : Str(o["kind"], path + ".kind");
        if (kind is not ("web" or "publication" or "entry")) throw Fail("doc.invalid", path + ".kind");
        if (kind != "web") r["kind"] = kind;
        string? Field(string name, int max) =>
            o[name] is null ? null : Plain(o[name], $"{path}.{name}", max, required: false) is { Length: > 0 } v ? v : null;
        void Put(string name, string? value) { if (value is not null) r[name] = value; }
        string? Url()
        {
            if (o["url"] is not { } u) return null;
            var raw = Str(u, path + ".url");
            if (raw.Length == 0) return null;
            return EntryRules.TryNormalizeUrl(raw, out var url) ? url : throw Fail("doc.ref_url", path + ".url");
        }

        switch (kind)
        {
            case "entry":
            {
                var entryId = Field("entryId", 64);
                if (!PublicId.IsValid(entryId)) throw Fail("doc.ref_entry", path + ".entryId");
                Put("entryId", entryId);
                Put("title", Field("title", MaxRefTitleLength));
                break;
            }
            case "publication":
            {
                Put("authors", Field("authors", EntryRules.MaxAuthorsLength));
                var date = Field("date", 10);
                if (date is not null && !EntryRules.IsCitationDate(date)) throw Fail("doc.ref_date", path + ".date");
                Put("date", date);
                Put("title", Field("title", MaxRefTitleLength));
                Put("publisher", Field("publisher", EntryRules.MaxPublisherLength));
                foreach (var f in new[] { "volume", "issue", "pageStart", "pageEnd" }) Put(f, Field(f, EntryRules.MaxShortFieldLength));
                if (r["pageEnd"] is not null && r["pageStart"] is null) throw Fail("doc.invalid", path + ".pageStart");
                if (Field("doi", EntryRules.MaxDoiLength + 20) is { } rawDoi)
                {
                    if (!EntryRules.TryNormalizeDoi(rawDoi, out var doi)) throw Fail("doc.ref_doi", path + ".doi");
                    r["doi"] = doi;
                }
                var url = Url();
                if (url is not null && r["doi"] is not null) throw Fail("doc.invalid", path + ".url");
                Put("url", url);
                break;
            }
            default:
                Put("authors", Field("authors", EntryRules.MaxAuthorsLength));
                Put("title", Field("title", MaxRefTitleLength));
                Put("url", Url());
                break;
        }

        if (o["note"] is { } n && n.GetValueKind() == JsonValueKind.String)
        {
            var note = Clean(n.GetValue<string>()).Trim();
            if (Length(note) > MaxRefNoteLength) throw Fail("doc.too_long", path + ".note");
            if (note.Length > 0) r["note"] = note;
        }
        else if (o["note"] is not null) throw Fail("doc.invalid", path + ".note");
        return r;
    }

    // ---- inline -----------------------------------------------------------------------------

    private static readonly string[] Marks = ["b", "i", "u", "s", "code"];

    private static JsonArray Inlines(JsonNode? node, string path, State s)
    {
        var a = Arr(node, path);
        var output = new JsonArray();
        for (var i = 0; i < a.Count; i++)
        {
            var p = $"{path}[{i}]";
            var o = Obj(a[i], p);
            var kinds = (o.ContainsKey("t") ? 1 : 0) + (o.ContainsKey("ref") ? 1 : 0) + (o.ContainsKey("br") ? 1 : 0);
            if (kinds != 1) throw Fail("doc.invalid", p);

            if (o.ContainsKey("ref"))
            {
                var rid = Str(o["ref"], p + ".ref");
                if (!s.RefIds.Contains(rid)) throw Fail("doc.ref", p + ".ref");
                output.Add(new JsonObject { ["ref"] = rid });
                continue;
            }
            if (o.ContainsKey("br"))
            {
                if (!Flag(o["br"], p + ".br")) throw Fail("doc.invalid", p + ".br");
                output.Add(new JsonObject { ["br"] = true });
                continue;
            }

            if (o["t"] is not JsonValue tv || !tv.TryGetValue<string>(out var raw)) throw Fail("doc.invalid", p + ".t");
            var marks = new JsonObject();
            foreach (var m in Marks)
                if (Flag(o[m], $"{p}.{m}")) marks[m] = true;
            string? href = null;
            if (o["href"] is { } h)
            {
                var rawHref = Str(h, p + ".href");
                if (!TryNormalizeHref(rawHref, out href)) throw Fail("doc.link", p + ".href");
            }
            // A note with nothing to say is no note.
            var note = Plain(o["note"], p + ".note", MaxNoteLength, required: false) is { Length: > 0 } nt ? nt : null;

            // A newline inside a run is a line break.
            var parts = Clean(raw).Split('\n');
            for (var k = 0; k < parts.Length; k++)
            {
                if (k > 0) output.Add(new JsonObject { ["br"] = true });
                if (parts[k].Length == 0) continue;
                var run = new JsonObject { ["t"] = parts[k] };
                foreach (var (key, value) in marks) run[key] = value!.DeepClone();
                if (href is not null) run["href"] = href;
                if (note is not null) run["note"] = note;
                output.Add(run);
            }
        }
        return output;
    }

    /// <summary>Links in text: http(s) URLs (as <see cref="EntryRules.TryNormalizeUrl"/>) or mailto: addresses.</summary>
    public static bool TryNormalizeHref(string raw, out string href)
    {
        href = raw.Trim();
        if (href.StartsWith("mailto:", StringComparison.OrdinalIgnoreCase))
        {
            var address = href[7..];
            var q = address.IndexOf('?');
            var who = q >= 0 ? address[..q] : address;
            if (href.Length > MaxUrlLength || href.Any(c => char.IsWhiteSpace(c) || char.IsControl(c) || c is '"' or '<' or '>' or '\\')
                || who.Length == 0 || !who.Split(',').All(w => MailPattern().IsMatch(Uri.UnescapeDataString(w))))
                return false;
            href = "mailto:" + address;
            return true;
        }
        return EntryRules.TryNormalizeUrl(href, out href);
    }

    // ---- primitives -------------------------------------------------------------------------

    private static JsonObject Obj(JsonNode? n, string path) => n as JsonObject ?? throw Fail("doc.invalid", path);
    private static JsonArray Arr(JsonNode? n, string path) => n as JsonArray ?? throw Fail("doc.invalid", path);

    private static string Str(JsonNode? n, string path) =>
        n is JsonValue v && v.TryGetValue<string>(out var s) ? s : throw Fail("doc.invalid", path);

    private static bool Bool(JsonNode? n, string path) =>
        n is JsonValue v && v.TryGetValue<bool>(out var b) ? b : throw Fail("doc.invalid", path);

    /// <summary>An optional <c>true</c> flag: absent (or false) is false; anything else is invalid.</summary>
    private static bool Flag(JsonNode? n, string path) => n is not null && Bool(n, path);

    private static double Number(JsonNode? n, string path) =>
        n is JsonValue v && v.TryGetValue<JsonElement>(out var e) && e.ValueKind == JsonValueKind.Number ? e.GetDouble()
        : throw Fail("doc.invalid", path);

    private static long Integer(JsonNode? n, string path) =>
        n is JsonValue v && v.TryGetValue<JsonElement>(out var e) && e.ValueKind == JsonValueKind.Number && e.TryGetInt64(out var l) ? l
        : throw Fail("doc.invalid", path);

    private static string Id(JsonNode? n, string path)
    {
        var id = n is JsonValue v && v.TryGetValue<string>(out var s) ? s : throw Fail("doc.id", path);
        return id.Length is > 0 and <= MaxIdLength && IdPattern().IsMatch(id) ? id : throw Fail("doc.id", path);
    }

    /// <summary>A single-line string, normalized and trimmed. Null when absent (or empty and not required).</summary>
    private static string? Plain(JsonNode? n, string path, int max, bool required)
    {
        if (n is null) return required ? throw Fail("doc.invalid", path) : null;
        var s = Text.PlainText.Normalize(Str(n, path), singleLine: true);
        if (required && s.Length == 0) throw Fail("doc.invalid", path);
        if (Length(s) > max) throw Fail("doc.too_long", path);
        return s;
    }

    /// <summary>
    /// What <see cref="Text.PlainText.Normalize"/> does, without trimming (runs of text meet other runs):
    /// CRLF to LF, no control characters but LF and TAB, no bidi controls, no lone surrogates, NFC.
    /// </summary>
    internal static string Clean(string input)
    {
        var sb = new StringBuilder(input.Length);
        for (var i = 0; i < input.Length; i++)
        {
            var ch = input[i];
            if (ch == '\r')
            {
                if (i + 1 < input.Length && input[i + 1] == '\n') i++;
                ch = '\n';
            }
            if (ch is '\n' or '\t') { sb.Append(ch); continue; }
            if (char.IsHighSurrogate(ch))
            {
                if (i + 1 < input.Length && char.IsLowSurrogate(input[i + 1])) sb.Append(ch).Append(input[++i]);
                continue;
            }
            if (char.IsLowSurrogate(ch) || char.IsControl(ch) || ch is >= '\u202A' and <= '\u202E' or >= '\u2066' and <= '\u2069') continue;
            sb.Append(ch);
        }
        return sb.ToString().Normalize(NormalizationForm.FormC);
    }

    private static int Length(string s) => StringInfo.ParseCombiningCharacters(s).Length;

    // ---- canonical form -----------------------------------------------------------------------

    private static readonly JsonSerializerOptions Compact = new()
    {
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    /// <summary>
    /// The stored form: compact JSON with each row and each reference on its own line, so the
    /// revision history's line diffs stay small when one block changes.
    /// </summary>
    public static string Canonical(JsonObject root)
    {
        var sb = new StringBuilder();
        sb.Append("{\"v\":").Append(Version).Append(",\"rows\":[");
        AppendLines(sb, root["rows"]!.AsArray());
        sb.Append("],\"refs\":[");
        AppendLines(sb, root["refs"]!.AsArray());
        sb.Append(']');
        if (root["thumbnail"] is { } th) sb.Append(",\"thumbnail\":").Append(th.ToJsonString(Compact));
        sb.Append('}');
        return sb.ToString();
    }

    private static void AppendLines(StringBuilder sb, JsonArray items)
    {
        for (var i = 0; i < items.Count; i++)
        {
            sb.Append('\n');
            sb.Append(items[i]!.ToJsonString(Compact));
            if (i < items.Count - 1) sb.Append(',');
        }
        if (items.Count > 0) sb.Append('\n');
    }

    [GeneratedRegex(@"^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?)?\z")]
    private static partial Regex TakenAtPattern();

    [GeneratedRegex("^[0-9a-f]{7,64}\\z")]
    private static partial Regex CommitPattern();

    /// <summary>
    /// TeX that defines macros: a few characters could then expand into an equation that takes the
    /// page's server minutes to render, for every reader. The page refuses to render them as well.
    /// </summary>
    public static bool DefinesMacros(string tex) => MacroDefinition().IsMatch(tex);

    [GeneratedRegex(@"\\(?:def|gdef|edef|xdef|let|futurelet|global|long|newcommand|renewcommand|providecommand)(?![A-Za-z])")]
    private static partial Regex MacroDefinition();

    [GeneratedRegex("^#[0-9A-Fa-f]{6}\\z")]
    private static partial Regex HexColorPattern();

    [GeneratedRegex("^[A-Z]{3}\\z")]
    private static partial Regex CurrencyPattern();

    [GeneratedRegex("^[A-Za-z0-9_-]+\\z")]
    private static partial Regex IdPattern();

    [GeneratedRegex("^[A-Za-z0-9_-]{11}\\z")]
    private static partial Regex YouTubeId();

    [GeneratedRegex("^[0-9]{1,20}\\z")]
    private static partial Regex VimeoId();

    [GeneratedRegex("^[A-Za-z0-9][A-Za-z0-9_+#.-]*\\z")]
    private static partial Regex LanguagePattern();

    [GeneratedRegex("^[0-9a-fA-F]{64}\\z")]
    private static partial Regex Sha256Pattern();

    [GeneratedRegex(@"^[^\s@<>()\[\]\\,;:""]+@[^\s@<>()\[\]\\,;:""]+\z")]
    private static partial Regex MailPattern();
}
