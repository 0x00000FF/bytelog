using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Bytelog.Api.Extensions;

public static class ExtensionKinds
{
    public const string Theme = "theme";
    public const string Plugin = "plugin";

    public static bool IsKind(string? kind) => kind is Theme or Plugin;
}

public sealed record ExtensionAuthor(string Name, string? Email, string? Url);

/// <summary>
/// A theme variable the admin may set. <paramref name="Default"/> is a <c>{light, dark}</c> object for a
/// color, a bool for a boolean, a string otherwise. <paramref name="Label"/> is a string, a
/// <c>{ko, en, ja}</c> object, or null.
/// </summary>
public sealed record ThemeVariable(string Name, string Type, JsonNode Default, IReadOnlyList<string>? Options, JsonNode? Label);

/// <summary>
/// A block a plugin adds to the editor: its custom elements, its data schema (a file), its first data.
/// <paramref name="Schema"/> is null only in a manifest stored before schemas were required.
/// </summary>
public sealed record PluginBlock(string Name, JsonNode Label, string View, string Editor, string? Schema, JsonObject? Initial);

/// <summary>A package's manifest.json, validated and normalized (see extensions-contract §1).</summary>
public sealed record ExtensionManifest
{
    public required string Kind { get; init; }
    public required string Id { get; init; }
    public required string Name { get; init; }
    public required string Version { get; init; }
    public string? Description { get; init; }
    public required ExtensionAuthor Author { get; init; }
    public string? Homepage { get; init; }
    public string? License { get; init; }
    /// <summary>Every file of the package but the manifest and its signature: path → SHA-256 (lower-case hex).</summary>
    public IReadOnlyDictionary<string, string> Files { get; init; } = new Dictionary<string, string>();
    /// <summary>A stylesheet (a theme's or a plugin's), one of <see cref="Files"/>.</summary>
    public string? Style { get; init; }
    /// <summary>A theme's ES module defining its slot widgets (custom elements), one of <see cref="Files"/>.</summary>
    public string? Script { get; init; }
    /// <summary>
    /// A theme's server templates, by name ("header", "partials/meta") → path: the files under
    /// templates/ ending in .liquid (no field of their own in the manifest). Kept as text; the
    /// frontend renders them.
    /// </summary>
    public IReadOnlyDictionary<string, string> Templates { get; init; } = new Dictionary<string, string>();

    /// <summary>A theme's own token defaults: a color token → <c>{light, dark}</c>, a length token → string.</summary>
    public IReadOnlyDictionary<string, JsonNode> Tokens { get; init; } = new Dictionary<string, JsonNode>();
    /// <summary>A theme's own layout defaults: slot → value.</summary>
    public IReadOnlyDictionary<string, string> Layout { get; init; } = new Dictionary<string, string>();
    public IReadOnlyList<ThemeVariable> Variables { get; init; } = [];

    /// <summary>A plugin's ES module.</summary>
    public string? Main { get; init; }
    public IReadOnlyList<PluginBlock> Blocks { get; init; } = [];

    public bool IsTheme => Kind == ExtensionKinds.Theme;

    /// <summary>The manifest as stored: the same format it was read from, normalized (reading it again gives it back).</summary>
    public JsonObject ToJson()
    {
        var author = new JsonObject { ["name"] = Author.Name };
        if (Author.Email is not null) author["email"] = Author.Email;
        if (Author.Url is not null) author["url"] = Author.Url;
        var o = new JsonObject
        {
            ["bytelog"] = ExtensionManifestReader.FormatVersion,
            ["kind"] = Kind,
            ["id"] = Id,
            ["name"] = Name,
            ["version"] = Version,
        };
        if (Description is not null) o["description"] = Description;
        o["author"] = author;
        if (Homepage is not null) o["homepage"] = Homepage;
        if (License is not null) o["license"] = License;
        var files = new JsonObject();
        foreach (var (path, sha) in Files) files[path] = sha;
        o["files"] = files;
        if (Style is not null) o["style"] = Style;
        if (IsTheme)
        {
            if (Script is not null) o["script"] = Script;
            if (Tokens.Count > 0)
            {
                var tokens = new JsonObject();
                foreach (var (name, value) in Tokens) tokens[name] = value.DeepClone();
                o["tokens"] = tokens;
            }
            if (Layout.Count > 0)
            {
                var layout = new JsonObject();
                foreach (var (slot, value) in Layout) layout[slot] = value;
                o["layout"] = layout;
            }
            if (Variables.Count > 0)
            {
                var variables = new JsonObject();
                foreach (var v in Variables)
                {
                    var vo = new JsonObject { ["type"] = v.Type };
                    if (v.Options is not null) vo["options"] = new JsonArray([.. v.Options.Select(x => (JsonNode)x)]);
                    if (v.Type == ThemeVariableTypes.Color)
                    {
                        vo["default"] = v.Default["light"]!.GetValue<string>();
                        vo["dark"] = v.Default["dark"]!.GetValue<string>();
                    }
                    else vo["default"] = v.Default.DeepClone();
                    if (v.Label is not null) vo["label"] = v.Label.DeepClone();
                    variables[v.Name] = vo;
                }
                o["variables"] = variables;
                // The database (jsonb) keeps an object's keys in an order of its own: the manifest's order is kept here.
                o[ExtensionManifestReader.VariableOrderField] = new JsonArray([.. Variables.Select(v => (JsonNode)v.Name)]);
            }
        }
        else
        {
            o["main"] = Main;
            var blocks = new JsonArray();
            foreach (var b in Blocks)
            {
                var bo = new JsonObject { ["name"] = b.Name, ["label"] = b.Label.DeepClone(), ["view"] = b.View, ["editor"] = b.Editor };
                if (b.Schema is not null) bo["schema"] = b.Schema;
                if (b.Initial is not null) bo["initial"] = b.Initial.DeepClone();
                blocks.Add(bo);
            }
            o["blocks"] = blocks;
        }
        return o;
    }
}

public static class ThemeVariableTypes
{
    public const string Color = "color";
    public const string Length = "length";
    public const string Enum = "enum";
    public const string Boolean = "boolean";
    public const string Text = "text";

    public static bool IsType(string? type) => type is Color or Length or Enum or Boolean or Text;
}

/// <summary>
/// Reads manifest.json. Errors are codes for the client's error packs: "extension.unsupported",
/// "extension.bad_path|path", or "extension.manifest_invalid|field" with the JSON path of the
/// first field found wrong.
/// </summary>
public static partial class ExtensionManifestReader
{
    public const int FormatVersion = 1;
    public const int MaxNameLength = 60;
    public const int MaxDescriptionLength = 300;
    public const int MaxAuthorNameLength = 100;
    public const int MaxEmailLength = 200;
    public const int MaxUrlLength = 500;
    public const int MaxLicenseLength = 60;
    public const int MaxVariables = 40;
    public const int MaxEnumOptions = 12;
    public const int MaxTextDefaultLength = 200;
    public const int MaxLabelLength = 60;
    public const int MinBlocks = 1, MaxBlocks = 10;
    public const int MaxInitialBytes = 4 * 1024;
    /// <summary>Nesting a block's first data may have (as a document block's data, <see cref="Docs.DocRules.MaxPluginDataDepth"/>).</summary>
    public const int MaxInitialDepth = Docs.DocRules.MaxPluginDataDepth;

    /// <summary>The names in a package that are not its listed files.</summary>
    public const string ManifestPath = "manifest.json";
    public const string SignaturePath = "signature.asc";
    public const string PublicKeyPath = "publickey.asc";
    public static bool IsReserved(string path) => path is ManifestPath or SignaturePath or PublicKeyPath;

    public static readonly IReadOnlyList<string> AllowedExtensions =
        [".js", ".css", ".json", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".woff2", ".txt", ".md", ".liquid"];

    public const string TemplateExtension = ".liquid";
    public const string TemplatesFolder = "templates/";
    public const int MaxTemplates = 24;
    /// <summary>The templates a theme may give (besides partials).</summary>
    public static readonly IReadOnlyList<string> TemplateNames = ["header", "footer", "card", "entry"];

    private sealed class Invalid(string code) : Exception(code)
    {
        public string Code { get; } = code;
    }

    private static Invalid Field(string path) => new($"extension.manifest_invalid|{path}");

    /// <summary>A path a package may hold: the pattern, no empty, "." or ".." segment.</summary>
    public static bool IsValidPath(string? path)
    {
        if (path is null || !PathPattern().IsMatch(path) || path.Contains("//", StringComparison.Ordinal)) return false;
        return path.Split('/').All(seg => seg is not ("" or "." or ".."));
    }

    /// <summary>A listed file's path: a valid path with an allowed extension, not one of the reserved names.</summary>
    public static bool IsValidFilePath(string? path) =>
        IsValidPath(path) && !IsReserved(path!) && AllowedExtensions.Contains(ExtensionOf(path!));

    public static string ExtensionOf(string path)
    {
        var name = path[(path.LastIndexOf('/') + 1)..];
        var dot = name.LastIndexOf('.');
        return dot <= 0 ? "" : name[dot..];
    }

    public static bool IsId(string? id) => id is not null && IdPattern().IsMatch(id);
    public static bool IsBlockName(string? name) => name is not null && BlockNamePattern().IsMatch(name);

    /// <summary>Parses manifest.json (strict UTF-8).</summary>
    public static bool TryRead(byte[] bytes, out ExtensionManifest manifest, out string error)
    {
        manifest = null!;
        error = "";
        JsonNode? node;
        try
        {
            var text = new UTF8Encoding(false, throwOnInvalidBytes: true).GetString(bytes);
            if (text.Length > 0 && text[0] == '\uFEFF') text = text[1..];
            node = JsonNode.Parse(text, documentOptions: new JsonDocumentOptions { MaxDepth = 32 });
        }
        catch (Exception e) when (e is JsonException or DecoderFallbackException or ArgumentException)
        {
            error = "extension.manifest_invalid";
            return false;
        }
        return TryRead(node, out manifest, out error);
    }

    /// <param name="stored">
    /// The manifest of an installed extension, as stored: what was installed before a rule was added
    /// still reads (a plugin block without a schema; its blocks' data then never fits).
    /// </param>
    public static bool TryRead(JsonNode? node, out ExtensionManifest manifest, out string error, bool stored = false)
    {
        manifest = null!;
        error = "";
        try
        {
            manifest = Read(node, stored);
            return true;
        }
        catch (Invalid e)
        {
            error = e.Code;
            return false;
        }
        catch (Exception e) when (e is InvalidOperationException or ArgumentException or FormatException)
        {
            // A value of a kind the reader did not expect, or a duplicate key: the manifest is not usable.
            error = "extension.manifest_invalid";
            return false;
        }
    }

    private static ExtensionManifest Read(JsonNode? node, bool stored)
    {
        if (node is not JsonObject o) throw new Invalid("extension.manifest_invalid");
        if (o["bytelog"] is not JsonValue fv || !fv.TryGetValue<int>(out var format) || format != FormatVersion)
            throw new Invalid("extension.unsupported");
        var kind = Str(o["kind"], "kind");
        if (!ExtensionKinds.IsKind(kind)) throw Field("kind");
        var id = Str(o["id"], "id");
        if (!IsId(id)) throw Field("id");
        var name = Plain(o["name"], "name", MaxNameLength, required: true)!;
        var version = Str(o["version"], "version");
        if (!VersionPattern().IsMatch(version)) throw Field("version");
        var description = o["description"] is null ? null : Normalize(Str(o["description"], "description"), singleLine: false);
        if (description is not null && Text.PlainText.Length(description) > MaxDescriptionLength) throw Field("description");
        if (description is { Length: 0 }) description = null;

        var ao = Obj(o["author"], "author");
        var authorName = Plain(ao["name"], "author.name", MaxAuthorNameLength, required: true)!;
        var email = Plain(ao["email"], "author.email", MaxEmailLength, required: false);
        if (email is { Length: > 0 } && !MailPattern().IsMatch(email)) throw Field("author.email");
        var authorUrl = Url(ao["url"], "author.url");
        var homepage = Url(o["homepage"], "homepage");
        var license = Plain(o["license"], "license", MaxLicenseLength, required: false);

        var files = new Dictionary<string, string>(StringComparer.Ordinal);
        if (o["files"] is not null)
        {
            foreach (var (path, value) in Obj(o["files"], "files"))
            {
                if (!IsValidFilePath(path)) throw new Invalid($"extension.bad_path|{path}");
                if (value is not JsonValue hv || !hv.TryGetValue<string>(out var hash) || !HashPattern().IsMatch(hash))
                    throw Field($"files.{path}");
                files[path] = hash;
            }
        }

        string? FilePath(JsonNode? n, string field, string ext, bool required)
        {
            if (n is null) return required ? throw Field(field) : null;
            var p = Str(n, field);
            if (!files.ContainsKey(p) || ExtensionOf(p) != ext) throw Field(field);
            return p;
        }

        // Templates: a theme's .liquid files, all under templates/ (top-level names fixed, partials named freely).
        var templates = new SortedDictionary<string, string>(StringComparer.Ordinal);
        foreach (var path in files.Keys.Where(p => ExtensionOf(p) == TemplateExtension).Order(StringComparer.Ordinal))
        {
            if (kind != ExtensionKinds.Theme || !path.StartsWith(TemplatesFolder, StringComparison.Ordinal))
                throw new Invalid($"extension.bad_path|{path}");
            var templateName = path[TemplatesFolder.Length..^TemplateExtension.Length];
            if (!(TemplateNames.Contains(templateName) || PartialNamePattern().IsMatch(templateName))) throw Field("templates");
            templates[templateName] = path;
        }
        if (templates.Count > MaxTemplates) throw Field("templates");

        var style = FilePath(o["style"], "style", ".css", required: false);
        var m = new ExtensionManifest
        {
            Kind = kind,
            Id = id,
            Name = name,
            Version = version,
            Description = description,
            Author = new ExtensionAuthor(authorName, email is { Length: > 0 } ? email : null, authorUrl),
            Homepage = homepage,
            License = license is { Length: > 0 } ? license : null,
            Files = files,
            Style = style,
        };

        if (kind == ExtensionKinds.Theme)
        {
            return m with
            {
                Script = FilePath(o["script"], "script", ".js", required: false),
                Templates = templates,
                Tokens = ThemeTokens(o["tokens"]),
                Layout = ThemeLayout(o["layout"]),
                Variables = Ordered(ThemeVariables(o["variables"]), o[VariableOrderField]),
            };
        }

        var main = FilePath(o["main"], "main", ".js", required: true);
        var blocksIn = Arr(o["blocks"], "blocks");
        if (blocksIn.Count is < MinBlocks or > MaxBlocks) throw Field("blocks");
        var blocks = new List<PluginBlock>();
        var element = ElementPattern(id);
        for (var i = 0; i < blocksIn.Count; i++)
        {
            var path = $"blocks[{i}]";
            var bo = Obj(blocksIn[i], path);
            var blockName = Str(bo["name"], path + ".name");
            if (!IsBlockName(blockName) || blocks.Any(b => b.Name == blockName)) throw Field(path + ".name");
            var label = Label(bo["label"], path + ".label") ?? throw Field(path + ".label");
            var view = Str(bo["view"], path + ".view");
            if (!element.IsMatch(view)) throw Field(path + ".view");
            var editor = Str(bo["editor"], path + ".editor");
            if (!element.IsMatch(editor)) throw Field(path + ".editor");
            // Every block has a data schema: what a post holds for a plugin is checked against it.
            var schema = FilePath(bo["schema"], path + ".schema", ".json", required: !stored);
            JsonObject? initial = null;
            if (bo["initial"] is { } ini)
            {
                initial = Obj(ini, path + ".initial");
                if (Encoding.UTF8.GetByteCount(initial.ToJsonString()) > MaxInitialBytes || Depth(initial) > MaxInitialDepth)
                    throw Field(path + ".initial");
                initial = (JsonObject)initial.DeepClone();
            }
            blocks.Add(new PluginBlock(blockName, label, view, editor, schema, initial));
        }
        return m with { Main = main, Blocks = blocks };
    }

    /// <summary>Nesting of a JSON value: a scalar is 0, an object or array one more than its deepest member.</summary>
    public static int Depth(JsonNode? node) => node switch
    {
        JsonObject o => 1 + (o.Count == 0 ? 0 : o.Max(kv => Depth(kv.Value))),
        JsonArray a => 1 + (a.Count == 0 ? 0 : a.Max(Depth)),
        _ => 0,
    };

    // ---- themes -----------------------------------------------------------------------------

    private static Dictionary<string, JsonNode> ThemeTokens(JsonNode? node)
    {
        var tokens = new Dictionary<string, JsonNode>(StringComparer.Ordinal);
        if (node is null) return tokens;
        foreach (var (name, value) in Obj(node, "tokens"))
        {
            var path = $"tokens.{name}";
            tokens[name] = TokenValue(name, value) ?? throw Field(path);
        }
        return tokens;
    }

    /// <summary>A token's value, normalized (a color pair, a length), or null when it is not one (or not a token).</summary>
    public static JsonNode? TokenValue(string name, JsonNode? value)
    {
        if (ThemeDefaults.IsColorToken(name)) return ColorPair(value, darkOptional: false);
        if (ThemeDefaults.IsLengthToken(name))
            return value is JsonValue v && v.TryGetValue<string>(out var s) && ThemeDefaults.IsLength(s) ? JsonValue.Create(s) : null;
        return null;
    }

    /// <summary>
    /// <c>{light, dark}</c> with colors (normalized), or null. With <paramref name="darkOptional"/> a
    /// missing dark takes the light value.
    /// </summary>
    public static JsonObject? ColorPair(JsonNode? value, bool darkOptional)
    {
        if (value is not JsonObject o || o.Any(kv => kv.Key is not ("light" or "dark"))) return null;
        var light = ThemeDefaults.NormalizeColor(o["light"] is JsonValue lv && lv.TryGetValue<string>(out var l) ? l : null);
        if (light is null) return null;
        string? dark;
        if (o["dark"] is null && darkOptional) dark = light;
        else dark = ThemeDefaults.NormalizeColor(o["dark"] is JsonValue dv && dv.TryGetValue<string>(out var d) ? d : null);
        return dark is null ? null : ThemeDefaults.Pair(light, dark);
    }

    private static Dictionary<string, string> ThemeLayout(JsonNode? node)
    {
        var layout = new Dictionary<string, string>(StringComparer.Ordinal);
        if (node is null) return layout;
        foreach (var (slot, value) in Obj(node, "layout"))
        {
            var options = ThemeDefaults.SlotOptions(slot);
            if (options is null || value is not JsonValue v || !v.TryGetValue<string>(out var s) || !options.Contains(s))
                throw Field($"layout.{slot}");
            layout[slot] = s;
        }
        return layout;
    }

    /// <summary>The order of a theme's variables, in the stored form (see <see cref="ExtensionManifest.ToJson"/>).</summary>
    public const string VariableOrderField = "variableOrder";

    /// <summary>The variables in the order given, when it names each of them once; else as they are.</summary>
    private static List<ThemeVariable> Ordered(List<ThemeVariable> variables, JsonNode? order)
    {
        if (order is not JsonArray a || a.Count != variables.Count) return variables;
        var names = a.Select(n => n is JsonValue v && v.TryGetValue<string>(out var s) ? s : null).ToList();
        if (names.Distinct().Count() != names.Count || names.Any(n => n is null || variables.All(x => x.Name != n))) return variables;
        return names.Select(n => variables.First(x => x.Name == n)).ToList();
    }

    private static List<ThemeVariable> ThemeVariables(JsonNode? node)
    {
        var list = new List<ThemeVariable>();
        if (node is null) return list;
        var o = Obj(node, "variables");
        if (o.Count > MaxVariables) throw Field("variables");
        foreach (var (name, value) in o)
        {
            var path = $"variables.{name}";
            if (!VariableNamePattern().IsMatch(name)) throw Field(path);
            var vo = Obj(value, path);
            var type = Str(vo["type"], path + ".type");
            if (!ThemeVariableTypes.IsType(type)) throw Field(path + ".type");
            var label = Label(vo["label"], path + ".label");
            IReadOnlyList<string>? options = null;
            JsonNode def;
            switch (type)
            {
                case ThemeVariableTypes.Color:
                {
                    var light = ThemeDefaults.NormalizeColor(vo["default"] is JsonValue lv && lv.TryGetValue<string>(out var l) ? l : null)
                        ?? throw Field(path + ".default");
                    var dark = light;
                    if (vo["dark"] is not null)
                        dark = ThemeDefaults.NormalizeColor(vo["dark"] is JsonValue dv && dv.TryGetValue<string>(out var d) ? d : null)
                            ?? throw Field(path + ".dark");
                    def = ThemeDefaults.Pair(light, dark);
                    break;
                }
                case ThemeVariableTypes.Length:
                {
                    var s = vo["default"] is JsonValue v && v.TryGetValue<string>(out var x) ? x : null;
                    if (!ThemeDefaults.IsLength(s)) throw Field(path + ".default");
                    def = s!;
                    break;
                }
                case ThemeVariableTypes.Enum:
                {
                    var arr = Arr(vo["options"], path + ".options");
                    if (arr.Count is 0 or > MaxEnumOptions) throw Field(path + ".options");
                    var opts = new List<string>();
                    foreach (var item in arr)
                    {
                        if (item is not JsonValue iv || !iv.TryGetValue<string>(out var opt) || !EnumOptionPattern().IsMatch(opt) || opts.Contains(opt))
                            throw Field(path + ".options");
                        opts.Add(opt);
                    }
                    options = opts;
                    if (vo["default"] is null) def = opts[0];
                    else
                    {
                        var s = vo["default"] is JsonValue v && v.TryGetValue<string>(out var x) ? x : null;
                        if (s is null || !opts.Contains(s)) throw Field(path + ".default");
                        def = s;
                    }
                    break;
                }
                case ThemeVariableTypes.Boolean:
                    if (vo["default"] is null) def = false;
                    else def = vo["default"] is JsonValue bv && bv.TryGetValue<bool>(out var b) ? b : throw Field(path + ".default");
                    break;
                default:
                {
                    var s = vo["default"] is null ? "" : Normalize(Str(vo["default"], path + ".default"), singleLine: true);
                    if (Text.PlainText.Length(s) > MaxTextDefaultLength) throw Field(path + ".default");
                    def = s;
                    break;
                }
            }
            list.Add(new ThemeVariable(name, type, def, options, label));
        }
        return list;
    }

    // ---- values -----------------------------------------------------------------------------

    /// <summary>A label: a string, or an object with some of ko, en, ja; each 1 to 60 characters. Null when absent.</summary>
    private static JsonNode? Label(JsonNode? node, string path)
    {
        if (node is null) return null;
        if (node is JsonValue v && v.TryGetValue<string>(out var s))
        {
            s = Normalize(s, singleLine: true);
            return s.Length == 0 || Text.PlainText.Length(s) > MaxLabelLength ? throw Field(path) : JsonValue.Create(s);
        }
        if (node is not JsonObject o || o.Count == 0) throw Field(path);
        var label = new JsonObject();
        foreach (var lang in new[] { "ko", "en", "ja" })
        {
            if (o[lang] is null) continue;
            var t = Normalize(Str(o[lang], $"{path}.{lang}"), singleLine: true);
            if (t.Length == 0 || Text.PlainText.Length(t) > MaxLabelLength) throw Field($"{path}.{lang}");
            label[lang] = t;
        }
        if (label.Count != o.Count) throw Field(path);   // other keys
        return label;
    }

    private static string? Url(JsonNode? node, string path)
    {
        if (node is null) return null;
        var s = Normalize(Str(node, path), singleLine: true);
        if (s.Length == 0) return null;
        if (s.Length > MaxUrlLength || !Uri.TryCreate(s, UriKind.Absolute, out var u) || u.Scheme is not ("http" or "https")
            || !string.IsNullOrEmpty(u.UserInfo) || s.Any(char.IsWhiteSpace))
            throw Field(path);
        return s;
    }

    private static string Normalize(string s, bool singleLine) => Text.PlainText.Normalize(s, singleLine).Trim();

    private static string? Plain(JsonNode? node, string path, int max, bool required)
    {
        if (node is null) return required ? throw Field(path) : null;
        var s = Normalize(Str(node, path), singleLine: true);
        if ((required && s.Length == 0) || Text.PlainText.Length(s) > max) throw Field(path);
        return s;
    }

    private static JsonObject Obj(JsonNode? n, string path) => n as JsonObject ?? throw Field(path);
    private static JsonArray Arr(JsonNode? n, string path) => n as JsonArray ?? throw Field(path);
    private static string Str(JsonNode? n, string path) =>
        n is JsonValue v && v.TryGetValue<string>(out var s) ? s : throw Field(path);

    private static Regex ElementPattern(string id) =>
        new($"^{Regex.Escape(id)}-[a-z0-9-]{{1,40}}\\z", RegexOptions.CultureInvariant);

    [GeneratedRegex("^[a-z0-9][a-z0-9._/-]{0,99}\\z")]
    private static partial Regex PathPattern();

    [GeneratedRegex("^[a-z][a-z0-9-]{1,39}\\z")]
    private static partial Regex IdPattern();

    [GeneratedRegex("^[a-z][a-z0-9-]{0,31}\\z")]
    private static partial Regex BlockNamePattern();

    [GeneratedRegex("^partials/[a-z][a-z0-9-]{0,31}\\z")]
    private static partial Regex PartialNamePattern();

    [GeneratedRegex("^[0-9]{1,4}\\.[0-9]{1,4}\\.[0-9]{1,4}(-[0-9A-Za-z.-]{1,20})?\\z")]
    private static partial Regex VersionPattern();

    [GeneratedRegex("^[0-9a-f]{64}\\z")]
    private static partial Regex HashPattern();

    [GeneratedRegex("^[a-z][a-zA-Z0-9]{0,31}\\z")]
    private static partial Regex VariableNamePattern();

    [GeneratedRegex("^[a-z0-9][a-z0-9-]{0,23}\\z")]
    private static partial Regex EnumOptionPattern();

    [GeneratedRegex(@"^[^\s@<>()\[\]\\,;:""]+@[^\s@<>()\[\]\\,;:""]+\z")]
    private static partial Regex MailPattern();
}
