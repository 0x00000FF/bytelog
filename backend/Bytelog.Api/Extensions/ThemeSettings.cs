using System.Text.Json.Nodes;

namespace Bytelog.Api.Extensions;

/// <summary>A theme's defaults: ByteDefault's values with what its manifest changes.</summary>
public sealed record ThemeModel(IReadOnlyDictionary<string, JsonNode> Tokens, IReadOnlyDictionary<string, string> Layout,
    IReadOnlyList<ThemeVariable> Variables);

/// <summary>A theme as the site uses it: its defaults with the admin's settings over them.</summary>
public sealed record ResolvedTheme(JsonObject Tokens, JsonObject Layout, IReadOnlyList<(string Name, string Type, JsonNode Value)> Variables);

/// <summary>
/// The admin's settings for a theme: <c>{ tokens, layout, variables }</c>. Every value is checked
/// against its type's pattern when it is saved and again when it is used, so nothing but a color, a
/// length or one of the known words ever reaches a stylesheet.
/// </summary>
public static class ThemeSettings
{
    private sealed class Invalid(string path) : Exception(path)
    {
        public string Path { get; } = path;
    }

    public static ThemeModel ModelOf(ExtensionManifest manifest)
    {
        var tokens = new Dictionary<string, JsonNode>(StringComparer.Ordinal);
        foreach (var name in ThemeDefaults.Tokens)
        {
            if (manifest.Tokens.TryGetValue(name, out var own)) tokens[name] = own.DeepClone();
            else if (ThemeDefaults.Colors.TryGetValue(name, out var c)) tokens[name] = ThemeDefaults.Pair(c.Light, c.Dark);
            else tokens[name] = ThemeDefaults.Lengths[name];
        }
        var layout = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (slot, options) in ThemeDefaults.Slots)
            layout[slot] = manifest.Layout.TryGetValue(slot, out var v) ? v : options[0];
        return new ThemeModel(tokens, layout, manifest.Variables);
    }

    public static JsonObject Empty() => new() { ["tokens"] = new JsonObject(), ["layout"] = new JsonObject(), ["variables"] = new JsonObject() };

    /// <summary>
    /// Validates and normalizes settings sent for a theme. A missing or null key is its default;
    /// <paramref name="error"/> is "extension.setting_invalid|path" for the first value found wrong.
    /// </summary>
    public static bool TryValidate(JsonNode? input, ExtensionManifest manifest, out JsonObject settings, out string error)
    {
        settings = Empty();
        error = "";
        try
        {
            if (input is null) return true;
            if (input is not JsonObject o) throw new Invalid("settings");
            foreach (var (key, value) in o)
            {
                if (key is not ("tokens" or "layout" or "variables")) throw new Invalid(key);
                if (value is null) continue;
                if (value is not JsonObject group) throw new Invalid(key);
                foreach (var (name, v) in group)
                {
                    if (v is null) continue;
                    var normalized = ValueOf(key, name, v, manifest) ?? throw new Invalid($"{key}.{name}");
                    settings[key]![name] = normalized;
                }
            }
            return true;
        }
        catch (Invalid e)
        {
            settings = Empty();
            error = $"extension.setting_invalid|{e.Path}";
            return false;
        }
        catch (Exception e) when (e is InvalidOperationException or ArgumentException)
        {
            settings = Empty();
            error = "extension.setting_invalid|settings";
            return false;
        }
    }

    /// <summary>
    /// Stored settings with only what still holds for <paramref name="manifest"/>: a theme's new version
    /// may have dropped a variable or changed its type. Used on update, and on every read.
    /// </summary>
    public static JsonObject Prune(JsonObject? stored, ExtensionManifest manifest)
    {
        var settings = Empty();
        if (stored is null) return settings;
        foreach (var key in new[] { "tokens", "layout", "variables" })
        {
            if (stored[key] is not JsonObject group) continue;
            foreach (var (name, v) in group)
            {
                JsonNode? normalized;
                try
                {
                    normalized = v is null ? null : ValueOf(key, name, v, manifest);
                }
                catch (Exception e) when (e is InvalidOperationException or ArgumentException)
                {
                    normalized = null;
                }
                if (normalized is not null) settings[key]![name] = normalized;
            }
        }
        return settings;
    }

    /// <summary>A value of the group, normalized, or null when it is not one the theme takes.</summary>
    private static JsonNode? ValueOf(string group, string name, JsonNode value, ExtensionManifest manifest)
    {
        switch (group)
        {
            case "tokens":
                return ExtensionManifestReader.TokenValue(name, value);
            case "layout":
            {
                var options = ThemeDefaults.SlotOptions(name);
                return options is not null && value is JsonValue v && v.TryGetValue<string>(out var s) && options.Contains(s) ? JsonValue.Create(s) : null;
            }
            default:
            {
                var variable = manifest.Variables.FirstOrDefault(x => x.Name == name);
                return variable is null ? null : VariableValue(variable, value);
            }
        }
    }

    /// <summary>A variable's value: <c>{light, dark}</c> for a color (dark may be left out), a bool, or a string.</summary>
    public static JsonNode? VariableValue(ThemeVariable variable, JsonNode value)
    {
        switch (variable.Type)
        {
            case ThemeVariableTypes.Color:
                return ExtensionManifestReader.ColorPair(value, darkOptional: true);
            case ThemeVariableTypes.Boolean:
                return value is JsonValue b && b.TryGetValue<bool>(out var flag) ? JsonValue.Create(flag) : null;
        }
        if (value is not JsonValue v || !v.TryGetValue<string>(out var s)) return null;
        switch (variable.Type)
        {
            case ThemeVariableTypes.Length:
                return ThemeDefaults.IsLength(s) ? JsonValue.Create(s) : null;
            case ThemeVariableTypes.Enum:
                return variable.Options!.Contains(s) ? JsonValue.Create(s) : null;
            default:
                var text = Text.PlainText.Normalize(s, singleLine: true);
                return Text.PlainText.Length(text) > ExtensionManifestReader.MaxTextDefaultLength ? null : JsonValue.Create(text);
        }
    }

    /// <summary>The theme's values: its defaults, with the settings (checked again) over them.</summary>
    public static ResolvedTheme Resolve(ExtensionManifest manifest, JsonObject? stored)
    {
        var model = ModelOf(manifest);
        var settings = Prune(stored, manifest);
        var tokens = new JsonObject();
        foreach (var (name, value) in model.Tokens) tokens[name] = (settings["tokens"]![name] ?? value).DeepClone();
        var layout = new JsonObject();
        foreach (var (slot, value) in model.Layout) layout[slot] = settings["layout"]![slot]?.DeepClone() ?? value;
        var variables = model.Variables
            .Select(v => (v.Name, v.Type, (settings["variables"]![v.Name] ?? v.Default).DeepClone()))
            .ToList();
        return new ResolvedTheme(tokens, layout, variables);
    }
}
