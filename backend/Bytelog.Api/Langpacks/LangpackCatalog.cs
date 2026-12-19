using System.Text.Json;

namespace Bytelog.Api.Langpacks;

/// <summary>
/// The built-in packs (ko, en, ja): every key a pack may have and the texts packs fall back to. A
/// copy of the frontend's TypeScript packs, written by <c>npm run langpack:catalog</c> into
/// builtin-messages.json (a frontend unit test fails while it is out of date).
/// </summary>
public sealed class LangpackCatalog
{
    private readonly Dictionary<string, IReadOnlyDictionary<string, string>> _packs = [];

    /// <summary>All keys, Korean's order first, then what only English or Japanese have (plural forms).</summary>
    public IReadOnlyList<string> Keys { get; }
    public IReadOnlySet<string> Known { get; }
    /// <summary>Keys of the plural messages.</summary>
    public IReadOnlySet<string> Plural { get; }

    public LangpackCatalog(string json)
    {
        using var doc = JsonDocument.Parse(json, new JsonDocumentOptions { MaxDepth = 32 });
        var keys = new List<string>();
        var known = new HashSet<string>();
        foreach (var code in LangCode.Builtin)
        {
            var issues = new List<LangpackIssue>();
            if (!doc.RootElement.TryGetProperty(code, out var tree) || !LangpackRules.TryFlatten(tree, out var texts, issues) || issues.Count > 0)
                throw new InvalidDataException($"builtin-messages.json: no usable \"{code}\" pack");
            _packs[code] = texts;
            foreach (var k in texts.Keys) if (known.Add(k)) keys.Add(k);
        }
        Keys = keys;
        Known = known;
        Plural = LangpackRules.PluralParents(keys);
    }

    /// <summary>A built-in pack's own texts, as shipped.</summary>
    public IReadOnlyDictionary<string, string> Texts(string builtin) => _packs[builtin];

    /// <summary>A built-in pack's texts with the admin's changes.</summary>
    public Dictionary<string, string> Layer(string builtin, IReadOnlyDictionary<string, string> changes) =>
        LangpackRules.Overlay(_packs[builtin], changes);

    /// <summary>
    /// What a pack shows: its texts, then its base pack's (with that pack's changes), then Korean's.
    /// For a built-in pack its texts are its changes over the shipped ones.
    /// </summary>
    public Dictionary<string, string> Effective(Langpack pack, Func<string, IReadOnlyDictionary<string, string>> changesOf)
    {
        var layers = new List<IReadOnlyDictionary<string, string>>();
        if (pack.Builtin) layers.Add(Layer(pack.Code, pack.Texts));
        else
        {
            layers.Add(pack.Texts);
            layers.Add(Layer(pack.Base, changesOf(pack.Base)));
        }
        if (pack.Code != "ko" && pack.Base != "ko") layers.Add(Layer("ko", changesOf("ko")));
        return LangpackRules.Merge(layers, Plural);
    }

    /// <summary>
    /// What a pack's texts are checked against and shown next to in the editor: for a built-in pack
    /// its shipped texts, for another its base pack as the site shows it.
    /// </summary>
    public Dictionary<string, string> Reference(Langpack pack, Func<string, IReadOnlyDictionary<string, string>> changesOf)
    {
        if (pack.Builtin)
            return pack.Code == "ko" ? new(_packs["ko"]) : LangpackRules.Merge([_packs[pack.Code], _packs["ko"]], Plural);
        var layers = new List<IReadOnlyDictionary<string, string>> { Layer(pack.Base, changesOf(pack.Base)) };
        if (pack.Base != "ko") layers.Add(Layer("ko", changesOf("ko")));
        return LangpackRules.Merge(layers, Plural);
    }

    /// <summary>The texts in catalog order (for files and the editor), anything else after them.</summary>
    public IEnumerable<KeyValuePair<string, string>> Ordered(IReadOnlyDictionary<string, string> texts) =>
        Keys.Where(texts.ContainsKey).Select(k => new KeyValuePair<string, string>(k, texts[k]))
            .Concat(texts.Where(kv => !Known.Contains(kv.Key)));

    private static readonly Lazy<LangpackCatalog> _builtin = new(() =>
    {
        using var stream = typeof(LangpackCatalog).Assembly.GetManifestResourceStream("Bytelog.Api.Langpacks.builtin-messages.json")
            ?? throw new InvalidOperationException("builtin-messages.json is not embedded");
        using var reader = new StreamReader(stream);
        return new LangpackCatalog(reader.ReadToEnd());
    });

    /// <summary>The catalog built into the API.</summary>
    public static LangpackCatalog Builtin => _builtin.Value;
}
