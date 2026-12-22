using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Bytelog.Api.Extensions;

/// <summary>
/// ByteDefault, the built-in theme, and the theme vocabulary every theme shares: the core tokens
/// (colors with a light and a dark value, lengths) and the layout slots. ByteDefault's values are the
/// ones in frontend/src/app/globals.css; another theme starts from them and changes what it names.
/// </summary>
public static partial class ThemeDefaults
{
    public const string Id = "bytedefault";
    public const string Name = "ByteDefault";
    public const string Version = "1.0.0";
    public const string AuthorName = "ByteLog";

    public static readonly IReadOnlyList<string> ColorTokens = ["bg", "surface", "text", "muted", "line", "accent", "accentSoft", "danger"];
    public static readonly IReadOnlyList<string> LengthTokens = ["radius", "pageMax", "sidebar"];
    public static readonly IReadOnlyList<string> Tokens = [.. ColorTokens, .. LengthTokens];

    public static readonly IReadOnlyDictionary<string, (string Light, string Dark)> Colors = new Dictionary<string, (string, string)>
    {
        ["bg"] = ("#fbfaf7", "#171614"),
        ["surface"] = ("#ffffff", "#1f1e1b"),
        ["text"] = ("#1f1d1a", "#ece8e1"),
        ["muted"] = ("#6f6a62", "#a19b91"),
        ["line"] = ("#e6e1d8", "#34312c"),
        ["accent"] = ("#8a4b2a", "#e0a07a"),
        ["accentSoft"] = ("#f4e9e1", "#3a2a20"),
        ["danger"] = ("#b3261e", "#ff8a80"),
    };

    public static readonly IReadOnlyDictionary<string, string> Lengths = new Dictionary<string, string>
    {
        ["radius"] = "8px",
        ["pageMax"] = "1500px",
        ["sidebar"] = "280px",
    };

    /// <summary>The layout slots, their values, and ByteDefault's choice (the first).</summary>
    public static readonly IReadOnlyList<(string Slot, IReadOnlyList<string> Options)> Slots =
    [
        ("header", ["bar", "centered"]),
        ("sidebar", ["right", "left", "none"]),
        ("list", ["cards", "compact"]),
    ];

    public static bool IsColorToken(string name) => ColorTokens.Contains(name);
    public static bool IsLengthToken(string name) => LengthTokens.Contains(name);
    public static IReadOnlyList<string>? SlotOptions(string slot) => Slots.FirstOrDefault(s => s.Slot == slot).Options;

    /// <summary>The built-in theme's manifest: it lives here, not in the database.</summary>
    public static readonly ExtensionManifest Manifest = new()
    {
        Kind = ExtensionKinds.Theme,
        Id = Id,
        Name = Name,
        Version = Version,
        Author = new ExtensionAuthor(AuthorName, null, null),
    };

    public static JsonObject Pair(string light, string dark) => new() { ["light"] = light, ["dark"] = dark };

    /// <summary>A color as themes write it (#rgb, #rrggbb, #rrggbbaa), in lower case; null when it is not one.</summary>
    public static string? NormalizeColor(string? value) =>
        value is not null && ColorPattern().IsMatch(value) ? value.ToLowerInvariant() : null;

    /// <summary>A CSS length themes may use: 0, or a number with px, rem, em, %, vw, vh or ch.</summary>
    public static bool IsLength(string? value) => value is not null && LengthPattern().IsMatch(value);

    [GeneratedRegex("^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\\z")]
    private static partial Regex ColorPattern();

    [GeneratedRegex(@"^(0|[0-9]{1,4}(\.[0-9]{1,3})?(px|rem|em|%|vw|vh|ch))\z")]
    private static partial Regex LengthPattern();
}
