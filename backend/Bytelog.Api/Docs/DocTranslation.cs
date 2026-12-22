using System.Net;
using System.Text;
using System.Text.Json.Nodes;

namespace Bytelog.Api.Docs;

/// <summary>
/// Translates documents without letting the model touch their structure. The translatable text —
/// runs of paragraphs, headings, list items, quotes, table cells, captions, image alt text and the
/// references' titles and notes — goes out as numbered segments with a little inline markup:
/// <code>
/// &lt;seg id="3"&gt;Read &lt;b&gt;this&lt;/b&gt; &lt;a id="1"&gt;page&lt;/a&gt;&lt;ref id="2"/&gt;&lt;br/&gt;and &lt;code id="1"/&gt;.&lt;/seg&gt;
/// </code>
/// Links go by number (URLs never leave), a side note wraps its span by number (&lt;note id="1"&gt;)
/// and its text goes as a segment of its own, code runs and citations are opaque placeholders, and
/// everything else (code blocks, math, files, link cards, ids, URLs) is never sent. The reply is
/// parsed back and checked against the source: every segment exactly once, the same citations,
/// code runs and line breaks, only the source's links and notes. Anything else fails the translation.
/// </summary>
public static class DocTranslation
{
    public const string SegmentTag = "seg";

    /// <summary>A document ready to send: the segments' markup and how to put a reply back.</summary>
    public sealed class Prepared
    {
        internal JsonObject Source { get; init; } = null!;
        internal List<Segment> Segments { get; } = [];
        internal List<string> Links { get; } = [];
        internal List<JsonObject> CodeRuns { get; } = [];
        internal List<string> RefIds { get; } = [];
        /// <summary>The notes on spans of text, each once; their text is translated in a segment of its own.</summary>
        internal List<string> Notes { get; } = [];

        /// <summary>The body to translate: the segments, a blank line apart. Empty when there is no text.</summary>
        public string Body { get; internal set; } = "";
        public int Count => Segments.Count;
    }

    internal sealed class Segment
    {
        public int Id;
        /// <summary>Inline segments are rewritten in place; plain ones (alt, ref title/note) through Set.</summary>
        public JsonArray? Runs;
        public Action<JsonObject, string>? SetPlain;
        public Func<JsonObject, JsonArray>? Target;
        public string Markup = "";
        public Dictionary<string, int> Refs = new();
        public Dictionary<int, int> Codes = new();
        public HashSet<int> LinkIds = [];
        public HashSet<int> NoteIds = [];
        /// <summary>The note (1-based) this plain segment is the text of.</summary>
        public int? NoteOf;
        public int Breaks;
    }

    /// <summary>Segments a validated document (see <see cref="DocRules"/>).</summary>
    public static Prepared Prepare(JsonObject doc)
    {
        var p = new Prepared { Source = doc };
        var rowIndex = 0;
        foreach (var row in doc["rows"]!.AsArray())
        {
            var blockIndex = 0;
            foreach (var blockNode in row!["blocks"]!.AsArray())
            {
                var block = blockNode!.AsObject();
                var (r, b) = (rowIndex, blockIndex);
                JsonObject BlockOf(JsonObject d) => d["rows"]![r]!["blocks"]![b]!.AsObject();
                switch (block["type"]!.GetValue<string>())
                {
                    case "paragraph" or "heading" or "quote":
                        AddRuns(p, block["text"]!.AsArray(), d => BlockOf(d)["text"]!.AsArray());
                        break;
                    case "list":
                        for (var i = 0; i < block["items"]!.AsArray().Count; i++)
                        {
                            var k = i;
                            AddRuns(p, block["items"]![k]!.AsArray(), d => BlockOf(d)["items"]![k]!.AsArray());
                        }
                        break;
                    case "table":
                    {
                        var cells = block["cells"]!.AsArray();
                        for (var i = 0; i < cells.Count; i++)
                            for (var j = 0; j < cells[i]!.AsArray().Count; j++)
                            {
                                var (ci, cj) = (i, j);
                                // Formula cells show their result; their text is not translated.
                                if (cells[ci]![cj] is JsonObject cell && cell["formula"] is null)
                                    AddRuns(p, cell["text"]!.AsArray(), d => BlockOf(d)["cells"]![ci]![cj]!["text"]!.AsArray());
                            }
                        AddCaption(p, block, BlockOf);
                        break;
                    }
                    case "image":
                        if (block["alt"]?.GetValue<string>() is { Length: > 0 } alt)
                            AddPlain(p, alt, (d, v) => BlockOf(d)["alt"] = v);
                        AddCaption(p, block, BlockOf);
                        break;
                    case "video" or "code":
                        AddCaption(p, block, BlockOf);
                        break;
                    // A plugin block is the plugin's data: it stays as it is (its fallback text too).
                    case "plugin":
                        break;
                }
                blockIndex++;
            }
            rowIndex++;
        }

        var refs = doc["refs"]!.AsArray();
        for (var i = 0; i < refs.Count; i++)
        {
            var k = i;
            // A publication keeps its title as published: that is what finds it.
            if (refs[k]!["kind"]?.GetValue<string>() != "publication" && refs[k]!["title"]?.GetValue<string>() is { Length: > 0 } title)
                AddPlain(p, title, (d, v) => d["refs"]![k]!["title"] = v);
            if (refs[k]!["note"]?.GetValue<string>() is { Length: > 0 } note) AddPlain(p, note, (d, v) => d["refs"]![k]!["note"] = v);
        }

        // Each note's text, once, after everything it is on.
        for (var i = 0; i < p.Notes.Count; i++)
            p.Segments.Add(new Segment { Id = p.Segments.Count + 1, NoteOf = i + 1, Markup = Escape(p.Notes[i]) });

        p.Body = string.Join("\n\n", p.Segments.Select(s => $"<{SegmentTag} id=\"{s.Id}\">{s.Markup}</{SegmentTag}>"));
        return p;
    }

    /// <summary>
    /// Turns a provider's reply for a prepared document into the stored translation: the rebuilt
    /// document's canonical JSON as the body (and its plain text), or "translate.invalid".
    /// </summary>
    public static (Translation.TranslationOutcome Outcome, string? Text) Finish(Prepared p, Translation.TranslationOutcome reply)
    {
        if (!reply.Ok) return (reply, null);
        if (!TryRebuild(p, reply.Body, out var rebuilt) || !DocRules.TryValidate(rebuilt, out var valid, out _))
            return (Translation.TranslationOutcome.Fail("translate.invalid"), null);
        return (reply with { Body = valid.Json }, valid.Text);
    }

    private static void AddCaption(Prepared p, JsonObject block, Func<JsonObject, JsonObject> blockOf)
    {
        if (block["caption"] is JsonArray cap) AddRuns(p, cap, d => blockOf(d)["caption"]!.AsArray());
    }

    private static void AddPlain(Prepared p, string text, Action<JsonObject, string> set)
    {
        p.Segments.Add(new Segment { Id = p.Segments.Count + 1, SetPlain = set, Markup = Escape(text) });
    }

    private static readonly (string Mark, string Tag)[] MarkTags = [("b", "b"), ("i", "i"), ("u", "u"), ("s", "s")];

    private static void AddRuns(Prepared p, JsonArray runs, Func<JsonObject, JsonArray> target)
    {
        // Nothing to say: no segment (citations and breaks alone stay as they are).
        if (!runs.Any(x => x is JsonObject o && o["t"] is not null && o["code"] is null && o["t"]!.GetValue<string>().Trim().Length > 0))
            return;
        var seg = new Segment { Id = p.Segments.Count + 1, Runs = runs, Target = target };
        var sb = new StringBuilder();
        foreach (var node in runs)
        {
            var x = node!.AsObject();
            if (x["ref"] is { } rv)
            {
                var rid = rv.GetValue<string>();
                var n = p.RefIds.IndexOf(rid);
                if (n < 0) { p.RefIds.Add(rid); n = p.RefIds.Count - 1; }
                sb.Append($"<ref id=\"{n + 1}\"/>");
                seg.Refs[rid] = seg.Refs.GetValueOrDefault(rid) + 1;
                continue;
            }
            if (x.ContainsKey("br")) { sb.Append("<br/>"); seg.Breaks++; continue; }
            if (x["code"] is not null)
            {
                p.CodeRuns.Add((JsonObject)x.DeepClone());
                var c = p.CodeRuns.Count;
                sb.Append($"<code id=\"{c}\"/>");
                seg.Codes[c] = 1;
                continue;
            }
            var open = new StringBuilder();
            var close = new StringBuilder();
            if (x["note"]?.GetValue<string>() is { } note)
            {
                var k = p.Notes.IndexOf(note);
                if (k < 0) { p.Notes.Add(note); k = p.Notes.Count - 1; }
                open.Append($"<note id=\"{k + 1}\">");
                close.Insert(0, "</note>");
                seg.NoteIds.Add(k + 1);
            }
            if (x["href"]?.GetValue<string>() is { } href)
            {
                var l = p.Links.IndexOf(href);
                if (l < 0) { p.Links.Add(href); l = p.Links.Count - 1; }
                open.Append($"<a id=\"{l + 1}\">");
                close.Insert(0, "</a>");
                seg.LinkIds.Add(l + 1);
            }
            foreach (var (mark, tag) in MarkTags)
                if (x[mark] is not null) { open.Append($"<{tag}>"); close.Insert(0, $"</{tag}>"); }
            sb.Append(open).Append(Escape(x["t"]!.GetValue<string>())).Append(close);
        }
        seg.Markup = sb.ToString();
        p.Segments.Add(seg);
    }

    private static string Escape(string s) => s.Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;");

    /// <summary>
    /// Puts a translated body back into a copy of the source. False (and no document) when the
    /// reply does not match the source's segments and markup.
    /// </summary>
    public static bool TryRebuild(Prepared p, string translated, out JsonObject doc)
    {
        doc = (JsonObject)p.Source.DeepClone();
        if (p.Segments.Count == 0) return true;

        if (!TrySplit(translated, out var parts)) return false;
        if (parts.Count != p.Segments.Count) return false;
        static string? Plain(string markup)
        {
            if (markup.Contains('<')) return null;
            var text = Text.PlainText.Normalize(WebUtility.HtmlDecode(markup), singleLine: true);
            return text.Length == 0 ? null : text;
        }
        // The notes' text first: the runs they are on are rebuilt with it.
        var notes = new string[p.Notes.Count];
        foreach (var seg in p.Segments)
        {
            if (seg.NoteOf is not { } k) continue;
            if (!parts.TryGetValue(seg.Id, out var markup) || Plain(markup) is not { } text) return false;
            notes[k - 1] = text;
        }
        foreach (var seg in p.Segments)
        {
            if (seg.NoteOf is not null) continue;
            if (!parts.TryGetValue(seg.Id, out var markup)) return false;
            if (seg.SetPlain is { } set)
            {
                if (Plain(markup) is not { } text) return false;
                set(doc, text);
                continue;
            }
            if (!TryParseRuns(p, seg, markup, notes, out var runs)) return false;
            var target = seg.Target!(doc);
            target.Clear();
            foreach (var r in runs) target.Add(r);
        }
        return true;
    }

    /// <summary>The reply's segments by id; false when one repeats or something else is between them.</summary>
    private static bool TrySplit(string body, out Dictionary<int, string> parts)
    {
        parts = [];
        var i = 0;
        var open = $"<{SegmentTag} id=\"";
        var end = $"</{SegmentTag}>";
        while (true)
        {
            var start = body.IndexOf(open, i, StringComparison.Ordinal);
            if (start < 0) return body[i..].Trim().Length == 0 && parts.Count > 0;
            if (body[i..start].Trim().Length > 0) return false;
            var q = body.IndexOf('"', start + open.Length);
            if (q < 0 || q + 1 >= body.Length || body[q + 1] != '>') return false;
            if (!int.TryParse(body.AsSpan(start + open.Length, q - start - open.Length), out var id)) return false;
            var close = body.IndexOf(end, q + 2, StringComparison.Ordinal);
            if (close < 0) return false;
            if (!parts.TryAdd(id, body[(q + 2)..close])) return false;
            i = close + end.Length;
        }
    }

    private static bool TryParseRuns(Prepared p, Segment seg, string markup, string[] notes, out List<JsonObject> result)
    {
        result = [];
        var runs = result;
        var marks = new List<string>();
        int? link = null;
        int? note = null;
        var noteIds = new HashSet<int>();
        var refs = new Dictionary<string, int>();
        var codes = new Dictionary<int, int>();
        var links = new HashSet<int>();
        var breaks = 0;
        var text = new StringBuilder();

        void Flush()
        {
            if (text.Length == 0) return;
            var t = WebUtility.HtmlDecode(text.ToString());
            text.Clear();
            t = DocRules.Clean(t).Replace('\n', ' ');
            if (t.Length == 0) return;
            var run = new JsonObject { ["t"] = t };
            foreach (var (mark, tag) in MarkTags) if (marks.Contains(tag)) run[mark] = true;
            if (link is { } l) run["href"] = p.Links[l - 1];
            if (note is { } k) run["note"] = notes[k - 1];
            runs.Add(run);
        }

        var i = 0;
        while (i < markup.Length)
        {
            var c = markup[i];
            if (c != '<') { text.Append(c); i++; continue; }
            var gt = markup.IndexOf('>', i);
            if (gt < 0) return false;
            var tag = markup[(i + 1)..gt].Trim();
            i = gt + 1;
            Flush();

            if (tag is "br/" or "br /" or "br") { runs.Add(new JsonObject { ["br"] = true }); breaks++; continue; }
            if (TryId(tag, "ref", selfClosing: true, out var rn))
            {
                if (rn < 1 || rn > p.RefIds.Count) return false;
                var rid = p.RefIds[rn - 1];
                refs[rid] = refs.GetValueOrDefault(rid) + 1;
                runs.Add(new JsonObject { ["ref"] = rid });
                continue;
            }
            if (TryId(tag, "code", selfClosing: true, out var cn))
            {
                if (cn < 1 || cn > p.CodeRuns.Count) return false;
                codes[cn] = codes.GetValueOrDefault(cn) + 1;
                runs.Add((JsonObject)p.CodeRuns[cn - 1].DeepClone());
                continue;
            }
            if (TryId(tag, "a", selfClosing: false, out var ln))
            {
                if (link is not null || !seg.LinkIds.Contains(ln)) return false;
                link = ln;
                links.Add(ln);
                continue;
            }
            if (tag == "/a") { if (link is null) return false; link = null; continue; }
            if (TryId(tag, "note", selfClosing: false, out var nn))
            {
                if (note is not null || !seg.NoteIds.Contains(nn)) return false;
                note = nn;
                noteIds.Add(nn);
                continue;
            }
            if (tag == "/note") { if (note is null) return false; note = null; continue; }
            if (MarkTags.Any(m => m.Tag == tag)) { if (marks.Contains(tag)) return false; marks.Add(tag); continue; }
            if (tag.StartsWith('/') && MarkTags.Any(m => m.Tag == tag[1..])) { if (!marks.Remove(tag[1..])) return false; continue; }
            return false;   // anything else is not ours
        }
        Flush();
        if (marks.Count > 0 || link is not null || note is not null) return false;

        // The same citations, code runs, line breaks and links as the source segment.
        if (breaks != seg.Breaks || !SameCounts(refs, seg.Refs) || !SameCounts(codes, seg.Codes) || !links.SetEquals(seg.LinkIds)
            || !noteIds.SetEquals(seg.NoteIds)) return false;
        return runs.Any(r => r["t"] is not null && r["code"] is null);
    }

    private static bool SameCounts<T>(Dictionary<T, int> a, Dictionary<T, int> b) where T : notnull =>
        a.Count == b.Count && a.All(kv => b.TryGetValue(kv.Key, out var n) && n == kv.Value);

    private static bool TryId(string tag, string name, bool selfClosing, out int id)
    {
        id = 0;
        var t = tag;
        if (selfClosing)
        {
            if (!t.EndsWith('/')) return false;
            t = t[..^1].TrimEnd();
        }
        var prefix = name + " id=\"";
        if (!t.StartsWith(prefix, StringComparison.Ordinal) || !t.EndsWith('"')) return false;
        return int.TryParse(t.AsSpan(prefix.Length, t.Length - prefix.Length - 1), out id);
    }
}
