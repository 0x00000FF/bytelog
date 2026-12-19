using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Bytelog.Api.Text;

namespace Bytelog.Api.Langpacks;

/// <summary>A key a pack's texts can't take as given, and why: unknown, type, placeholders, markup, too_long.</summary>
public sealed record LangpackIssue(string[] Key, string Code);

/// <summary>
/// The parts of language packs that need no database: keys, merging, placeholders, checking a pack's
/// texts. The frontend does the same in src/i18n/packs.ts.
/// </summary>
public static partial class LangpackRules
{
    /// <summary>Joins a key's path. No key segment contains it ("errors" keys have dots, formula errors a slash).</summary>
    public const char Sep = '\u001F';
    public const int MaxTextLength = 2000;
    public const int MaxNameLength = 60;
    /// <summary>Texts in one pack, file or request; the built-in packs have under 2,000.</summary>
    public const int MaxKeys = 5000;
    public const int MaxDepth = 8;
    /// <summary>A pack's JSON (an import, a save): the built-in packs are about 70 KB each.</summary>
    public const int MaxBytes = 1024 * 1024;

    public static readonly string[] PluralForms = ["zero", "one", "other"];

    public static string KeyOf(IEnumerable<string> path) => string.Join(Sep, path);
    public static string[] PathOf(string key) => key.Split(Sep);

    /// <summary>
    /// The texts of a nested JSON object by key, in order. Nulls are left out; other non-text values,
    /// and keys with the separator, become <c>type</c> issues. False when the tree is not an object,
    /// too deep or has too many texts.
    /// </summary>
    public static bool TryFlatten(JsonElement tree, out Dictionary<string, string> texts, List<LangpackIssue> issues)
    {
        texts = [];
        if (tree.ValueKind != JsonValueKind.Object) return false;
        return Walk(tree, [], texts, issues);

        static bool Walk(JsonElement node, List<string> path, Dictionary<string, string> texts, List<LangpackIssue> issues)
        {
            if (path.Count >= MaxDepth) return false;
            foreach (var p in node.EnumerateObject())
            {
                path.Add(p.Name);
                var bad = p.Name.Length == 0 || p.Name.Contains(Sep) || p.Name.Any(char.IsControl);
                switch (p.Value.ValueKind)
                {
                    case JsonValueKind.Null:
                        break;
                    case JsonValueKind.String when !bad:
                        if (texts.Count >= MaxKeys) return false;
                        texts[KeyOf(path)] = p.Value.GetString()!;
                        break;
                    case JsonValueKind.Object when !bad:
                        if (!Walk(p.Value, path, texts, issues)) return false;
                        break;
                    default:
                        if (issues.Count >= MaxKeys) return false;
                        issues.Add(new LangpackIssue([.. path], "type"));
                        break;
                }
                path.RemoveAt(path.Count - 1);
            }
            return true;
        }
    }

    /// <summary>Texts back into a nested object, in the order given.</summary>
    public static JsonObject Unflatten(IEnumerable<KeyValuePair<string, string>> texts)
    {
        var root = new JsonObject();
        foreach (var (key, value) in texts)
        {
            var path = PathOf(key);
            var node = root;
            foreach (var seg in path[..^1])
            {
                if (node[seg] is JsonObject next) node = next;
                else node[seg] = node = new JsonObject();
            }
            node[path[^1]] = value;
        }
        return root;
    }

    /// <summary>The keys of plural messages (<c>{ other, one?, zero? }</c>) among the texts.</summary>
    public static HashSet<string> PluralParents(IEnumerable<string> keys)
    {
        var forms = new Dictionary<string, HashSet<string>>();
        var parents = new HashSet<string>();
        foreach (var key in keys)
        {
            var i = key.LastIndexOf(Sep);
            var parent = i < 0 ? "" : key[..i];
            var last = i < 0 ? key : key[(i + 1)..];
            if (!forms.TryGetValue(parent, out var set)) forms[parent] = set = [];
            set.Add(last);
        }
        foreach (var (parent, set) in forms)
            if (parent.Length > 0 && set.Contains("other") && set.All(PluralForms.Contains)) parents.Add(parent);
        return parents;
    }

    /// <summary>"a␟b␟one" → "a␟b" when that is a plural message, else null.</summary>
    public static string? PluralParentOf(string key, IReadOnlySet<string> plural)
    {
        var i = key.LastIndexOf(Sep);
        if (i < 0 || !PluralForms.Contains(key[(i + 1)..])) return null;
        var parent = key[..i];
        return plural.Contains(parent) ? parent : null;
    }

    /// <summary>
    /// Layers of texts, the first one winning; a plural message comes whole from the first layer that
    /// has any of its forms, so one language's "other" never sits next to another's "one".
    /// </summary>
    public static Dictionary<string, string> Merge(IEnumerable<IReadOnlyDictionary<string, string>> layers, IReadOnlySet<string> plural)
    {
        var result = new Dictionary<string, string>();
        var done = new HashSet<string>();
        foreach (var layer in layers)
        {
            foreach (var key in layer.Keys)
            {
                if (result.ContainsKey(key)) continue;
                if (PluralParentOf(key, plural) is not { } parent)
                {
                    result[key] = layer[key];
                    continue;
                }
                if (!done.Add(parent)) continue;
                foreach (var form in PluralForms)
                    if (layer.TryGetValue(parent + Sep + form, out var v)) result[parent + Sep + form] = v;
            }
        }
        return result;
    }

    /// <summary>A built-in pack's texts with the admin's changes over them.</summary>
    public static Dictionary<string, string> Overlay(IReadOnlyDictionary<string, string> texts, IReadOnlyDictionary<string, string> changes)
    {
        var result = new Dictionary<string, string>(texts);
        foreach (var (k, v) in changes) result[k] = v;
        return result;
    }

    [GeneratedRegex(@"\{([A-Za-z0-9_]+)\}")]
    private static partial Regex PlaceholderPattern();

    [GeneratedRegex(@"<[A-Za-z!/?]")]
    private static partial Regex MarkupPattern();

    /// <summary>The <c>{name}</c> placeholders a text uses.</summary>
    public static SortedSet<string> Placeholders(string text) =>
        new(PlaceholderPattern().Matches(text).Select(m => m.Groups[1].Value), StringComparer.Ordinal);

    /// <summary>Same placeholders as the reference. A plural form may leave out (or add) <c>{n}</c>: "1 reply" / "{n} replies".</summary>
    public static bool PlaceholdersMatch(string reference, string value, bool pluralForm)
    {
        var a = Placeholders(reference);
        var b = Placeholders(value);
        if (pluralForm)
        {
            a.Remove("n");
            b.Remove("n");
        }
        return a.SetEquals(b);
    }

    public static bool LooksLikeMarkup(string text) => MarkupPattern().IsMatch(text);

    /// <summary>What a key is checked against: its reference text, or for a plural form the reference lacks, the "other" form.</summary>
    public static string? ReferenceFor(string key, IReadOnlyDictionary<string, string> reference, IReadOnlySet<string> plural)
    {
        if (reference.TryGetValue(key, out var r)) return r;
        return PluralParentOf(key, plural) is { } parent && reference.TryGetValue(parent + Sep + "other", out var other) ? other : null;
    }

    /// <summary>
    /// A pack's texts checked against the keys there are and their reference texts. Texts are made
    /// single-line plain text (NFC, no control or bidi override characters); an empty text is no
    /// text. Returns what can be kept, and an issue for each key that can't.
    /// </summary>
    public static (Dictionary<string, string> Clean, List<LangpackIssue> Issues) Validate(
        IReadOnlyDictionary<string, string> texts, IReadOnlySet<string> known, IReadOnlyDictionary<string, string> reference,
        IReadOnlySet<string> plural)
    {
        var clean = new Dictionary<string, string>();
        var issues = new List<LangpackIssue>();
        foreach (var (key, raw) in texts)
        {
            if (!known.Contains(key)) { issues.Add(new LangpackIssue(PathOf(key), "unknown")); continue; }
            var value = PlainText.Normalize(raw, singleLine: true);
            if (value.Length == 0) continue;
            if (value.Length > MaxTextLength) { issues.Add(new LangpackIssue(PathOf(key), "too_long")); continue; }
            if (LooksLikeMarkup(value)) { issues.Add(new LangpackIssue(PathOf(key), "markup")); continue; }
            if (ReferenceFor(key, reference, plural) is { } r && !PlaceholdersMatch(r, value, PluralParentOf(key, plural) is not null))
            {
                issues.Add(new LangpackIssue(PathOf(key), "placeholders"));
                continue;
            }
            clean[key] = value;
        }
        return (clean, issues);
    }

    /// <summary>A pack's name in its own language: one line of 1–60 characters, no markup.</summary>
    public static string? NormalizeName(string? raw)
    {
        var name = PlainText.Normalize(raw, singleLine: true);
        return name.Length is 0 or > MaxNameLength || LooksLikeMarkup(name) ? null : name;
    }

    /// <summary>How complete a pack is: texts it has / texts its reference has (optional plural forms not counted).</summary>
    public static (int Filled, int Total) Completeness(
        IReadOnlyList<string> keys, IReadOnlyDictionary<string, string> own, IReadOnlyDictionary<string, string> reference, IReadOnlySet<string> plural)
    {
        int filled = 0, total = 0;
        foreach (var key in keys)
        {
            if (!reference.ContainsKey(key)) continue;
            if (PluralParentOf(key, plural) is not null && !key.EndsWith(Sep + "other", StringComparison.Ordinal)) continue;
            total++;
            if (own.ContainsKey(key)) filled++;
        }
        return (filled, total);
    }
}
