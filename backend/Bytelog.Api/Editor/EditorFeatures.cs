using System.Text.Json.Nodes;
using Bytelog.Api.Entries;

namespace Bytelog.Api.Editor;

/// <summary>
/// Where a document is written: a post's body, a comment in a post's thread (replies included), or
/// the guestbook (its entries and their replies).
/// </summary>
public static class EditorContexts
{
    public const string Post = "post";
    public const string Comment = "comment";
    public const string Guestbook = "guestbook";

    /// <summary>Every context, in the order they are shown.</summary>
    public static readonly IReadOnlyList<string> All = [Post, Comment, Guestbook];

    public static bool IsContext(string? name) => name is Post or Comment or Guestbook;

    /// <summary>The context of an entry: its thread's kind, and whether it is the thread's first entry.</summary>
    public static string Of(bool isRoot, string kind) => kind == EntryKinds.Guestbook ? Guestbook : isRoot ? Post : Comment;
}

/// <summary>
/// The editor's features an admin switches on or off per context. Paragraphs, line breaks and text are
/// always there; a post's chosen thumbnail is a post's alone and not a feature. A plugin's blocks are
/// <c>plugin:&lt;id&gt;</c>.
/// </summary>
public static class EditorFeatureKeys
{
    // Blocks
    public const string Heading = "heading";
    public const string List = "list";
    public const string Quote = "quote";
    public const string Divider = "divider";
    public const string Code = "code";
    /// <summary>A code block whose source is a git host (<c>source.kind == "git"</c>).</summary>
    public const string Embed = "embed";
    public const string Table = "table";
    public const string Math = "math";
    public const string Image = "image";
    public const string Video = "video";
    public const string File = "file";
    /// <summary>A link block (a page's preview card).</summary>
    public const string LinkCard = "linkCard";

    // Text, wherever it is (table cells and captions too)
    public const string Bold = "bold";
    public const string Italic = "italic";
    public const string Underline = "underline";
    public const string Strike = "strike";
    public const string InlineCode = "inlineCode";
    public const string Link = "link";
    /// <summary>Citations in the text, and the document's reference list.</summary>
    public const string Cite = "cite";
    public const string Note = "note";

    // Layout
    /// <summary>A row of two or more blocks, or with widths or spans.</summary>
    public const string Columns = "columns";
    /// <summary>A caption that says something, under an image, video, code block or table.</summary>
    public const string Caption = "caption";

    /// <summary>Not a feature: a post's chosen thumbnail, refused anywhere else under this name.</summary>
    public const string Thumbnail = "thumbnail";

    public const string PluginPrefix = "plugin:";

    /// <summary>Every built-in key, in the order the admin sees them.</summary>
    public static readonly IReadOnlyList<string> Builtin =
    [
        Heading, List, Quote, Divider, Code, Embed, Table, Math, Image, Video, File, LinkCard,
        Bold, Italic, Underline, Strike, InlineCode, Link, Cite, Note,
        Columns, Caption,
    ];

    private static readonly HashSet<string> BuiltinSet = new(Builtin, StringComparer.Ordinal);

    public static bool IsBuiltin(string? key) => key is not null && BuiltinSet.Contains(key);

    public static string Plugin(string id) => PluginPrefix + id;

    /// <summary>The built-in keys among <paramref name="keys"/>, each once, in display order.</summary>
    public static IReadOnlyList<string> Ordered(IEnumerable<string> keys)
    {
        var set = keys.ToHashSet(StringComparer.Ordinal);
        return Builtin.Where(set.Contains).ToList();
    }
}

/// <summary>
/// Which features each context has (<see cref="Contexts"/>: built-in keys, in display order) and where
/// each plugin's blocks may go (<see cref="Plugins"/>: contexts, for the plugins the admin has set).
/// Left unset: a post has every built-in feature, a comment and a guestbook entry pictures only, and a
/// plugin posts only.
/// </summary>
public sealed record EditorPolicy(
    IReadOnlyDictionary<string, IReadOnlyList<string>> Contexts,
    IReadOnlyDictionary<string, IReadOnlyList<string>> Plugins)
{
    /// <summary>A plugin's contexts while the admin has not set them.</summary>
    public static readonly IReadOnlyList<string> DefaultPluginContexts = [EditorContexts.Post];

    public static IReadOnlyList<string> DefaultFor(string context) =>
        context == EditorContexts.Post ? EditorFeatureKeys.Builtin : [EditorFeatureKeys.Image];

    public static readonly EditorPolicy Default = new(
        EditorContexts.All.ToDictionary(c => c, DefaultFor, StringComparer.Ordinal),
        new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal));

    /// <summary>The built-in features of a context, in display order.</summary>
    public IReadOnlyList<string> BuiltinFor(string context) =>
        Contexts.TryGetValue(context, out var keys) ? keys : DefaultFor(context);

    /// <summary>The contexts a plugin's blocks may go in, in display order.</summary>
    public IReadOnlyList<string> PluginContexts(string pluginId) =>
        Plugins.TryGetValue(pluginId, out var contexts) ? contexts : DefaultPluginContexts;

    /// <summary>Whether a document in <paramref name="context"/> may use <paramref name="key"/> (built-in or <c>plugin:&lt;id&gt;</c>).</summary>
    public bool Allows(string context, string key) =>
        key.StartsWith(EditorFeatureKeys.PluginPrefix, StringComparison.Ordinal)
            ? PluginContexts(key[EditorFeatureKeys.PluginPrefix.Length..]).Contains(context)
            : BuiltinFor(context).Contains(key);

    /// <summary>The same, with the plugin settings of these plugins only (the others fall back to the default).</summary>
    public EditorPolicy OnlyPlugins(IEnumerable<string> pluginIds)
    {
        var keep = pluginIds.ToHashSet(StringComparer.Ordinal);
        return this with
        {
            Plugins = Plugins.Where(p => keep.Contains(p.Key)).ToDictionary(p => p.Key, p => p.Value, StringComparer.Ordinal),
        };
    }

    // ---- stored form: { "contexts": { "post": [...], ... }, "plugins": { "<id>": ["post"] } } -------------

    public JsonObject ToJson()
    {
        var contexts = new JsonObject();
        foreach (var c in EditorContexts.All) contexts[c] = new JsonArray(BuiltinFor(c).Select(k => (JsonNode)k).ToArray());
        var plugins = new JsonObject();
        foreach (var (id, list) in Plugins.OrderBy(p => p.Key, StringComparer.Ordinal))
            plugins[id] = new JsonArray(list.Select(c => (JsonNode)c).ToArray());
        return new JsonObject { ["contexts"] = contexts, ["plugins"] = plugins };
    }

    /// <summary>
    /// Reads what is stored, forgivingly: unknown contexts, keys and malformed entries are dropped, and a
    /// context left out has its default.
    /// </summary>
    public static EditorPolicy Read(JsonNode? node)
    {
        if (node is not JsonObject o) return Default;
        var contexts = new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal);
        foreach (var c in EditorContexts.All)
            contexts[c] = o["contexts"] is JsonObject co && co[c] is JsonArray a ? EditorFeatureKeys.Ordered(Strings(a)) : DefaultFor(c);
        var plugins = new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal);
        if (o["plugins"] is JsonObject po)
        {
            foreach (var (id, value) in po)
            {
                if (value is not JsonArray a || !Extensions.ExtensionManifestReader.IsId(id)) continue;
                plugins[id] = OrderedContexts(Strings(a));
            }
        }
        return new EditorPolicy(contexts, plugins);
    }

    private static IEnumerable<string> Strings(JsonArray a) =>
        a.Select(x => x is JsonValue v && v.TryGetValue<string>(out var s) ? s : null).OfType<string>();

    /// <summary>The known contexts among <paramref name="names"/>, each once, in display order.</summary>
    public static IReadOnlyList<string> OrderedContexts(IEnumerable<string> names)
    {
        var set = names.ToHashSet(StringComparer.Ordinal);
        return EditorContexts.All.Where(set.Contains).ToList();
    }

    /// <summary>
    /// An admin's change, checked: every context named must be one, every key a built-in one, every plugin
    /// installed. A context or plugin left out keeps what it has.
    /// </summary>
    public static bool TryApply(EditorPolicy current, IReadOnlyDictionary<string, string[]?>? contexts,
        IReadOnlyDictionary<string, string[]?>? pluginContexts, IReadOnlyCollection<string> installedPlugins,
        out EditorPolicy next, out Dictionary<string, string[]> errors)
    {
        next = current;
        var contextErrors = new List<string>();
        var pluginErrors = new List<string>();
        void Add(List<string> list, string code) { if (!list.Contains(code)) list.Add(code); }

        var newContexts = new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal);
        foreach (var c in EditorContexts.All) newContexts[c] = current.BuiltinFor(c);
        foreach (var (name, keys) in contexts ?? new Dictionary<string, string[]?>())
        {
            if (!EditorContexts.IsContext(name)) { Add(contextErrors, $"editor.context_invalid|{name}"); continue; }
            foreach (var key in keys ?? [])
                if (!EditorFeatureKeys.IsBuiltin(key)) Add(contextErrors, $"editor.feature_invalid|{key}");
            newContexts[name] = EditorFeatureKeys.Ordered((keys ?? []).Where(EditorFeatureKeys.IsBuiltin));
        }

        var installed = installedPlugins.ToHashSet(StringComparer.Ordinal);
        var newPlugins = current.Plugins.Where(p => installed.Contains(p.Key))
            .ToDictionary(p => p.Key, p => p.Value, StringComparer.Ordinal);
        foreach (var (id, names) in pluginContexts ?? new Dictionary<string, string[]?>())
        {
            if (!installed.Contains(id)) { Add(pluginErrors, $"editor.plugin_invalid|{id}"); continue; }
            foreach (var name in names ?? [])
                if (!EditorContexts.IsContext(name)) Add(pluginErrors, $"editor.context_invalid|{name}");
            newPlugins[id] = OrderedContexts((names ?? []).Where(EditorContexts.IsContext));
        }

        errors = [];
        if (contextErrors.Count > 0) errors["contexts"] = [.. contextErrors];
        if (pluginErrors.Count > 0) errors["pluginContexts"] = [.. pluginErrors];
        if (errors.Count > 0) return false;
        next = new EditorPolicy(newContexts, newPlugins);
        return true;
    }
}
