using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Bytelog.Api.Csp;

/// <summary>
/// What an admin may put into the Content-Security-Policy. Every entry ends up in a response
/// header, so only plain origins pass: <c>https://host[:port][/path]</c>, optionally
/// <c>https://*.host</c>; plain http only for localhost and 127.0.0.1. No keywords, schemes,
/// bare wildcards, or anything that could end a source list or a directive.
/// </summary>
public static partial class CspRules
{
    public const int MaxPerDirective = 30;
    public const int MaxLength = 200;

    public const string Enforce = "enforce";
    public const string ReportOnly = "report";
    public static readonly string[] Modes = [Enforce, ReportOnly];

    /// <summary>Directives an admin can add origins to, in the order they are shown.</summary>
    public static readonly string[] Directives = ["script-src", "style-src", "img-src", "font-src", "connect-src", "media-src", "frame-src"];

    public static bool IsDirective(string? d) => d is not null && Directives.Contains(d);

    /// <summary>
    /// The editable directive a reported violation belongs to (script-src-elem → script-src), or
    /// null when it is none of them (worker-src, base-uri, frame-ancestors, …).
    /// </summary>
    public static string? TargetOf(string directive) => directive switch
    {
        "script-src" or "script-src-elem" or "script-src-attr" => "script-src",
        "style-src" or "style-src-elem" or "style-src-attr" => "style-src",
        "img-src" => "img-src",
        "font-src" => "font-src",
        "connect-src" => "connect-src",
        "media-src" => "media-src",
        "frame-src" or "child-src" => "frame-src",
        _ => null,
    };

    /// <summary>Blocked "URLs" that are not origins: shown in the reports, never addable.</summary>
    public static readonly string[] Keywords = ["inline", "eval", "wasm-eval"];

    [GeneratedRegex(@"^(?<scheme>[a-z]+)://(?<wild>\*\.)?(?<host>[^/:]+)(?::(?<port>[0-9]{1,5}))?(?<path>/.*)?$")]
    private static partial Regex SourceRx();

    [GeneratedRegex(@"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")]
    private static partial Regex LabelRx();

    // RFC 3986 path characters without the ones CSP or a header could trip over (; , ' * and so on).
    [GeneratedRegex(@"^(?:[A-Za-z0-9\-._~!$&()+=:@/]|%[0-9A-Fa-f]{2})*$")]
    private static partial Regex PathRx();

    private static readonly IdnMapping Idn = new() { UseStd3AsciiRules = true };

    /// <summary>
    /// The entry as it goes into the header (scheme and host lower-cased, IDN as punycode, default
    /// port dropped), or an error code: <c>csp.source_too_long|200</c>, <c>csp.source_invalid|value</c>,
    /// <c>csp.source_insecure|value</c>.
    /// </summary>
    public static (string? Value, string? Error) Normalize(string? raw)
    {
        var s = raw?.Trim() ?? "";
        if (s.Length == 0) return (null, $"csp.source_invalid|");
        if (s.Length > MaxLength) return (null, $"csp.source_too_long|{MaxLength}");
        var invalid = (null as string, $"csp.source_invalid|{Echo(s)}");
        foreach (var c in s)
            if (char.IsWhiteSpace(c) || char.IsControl(c) || c is ';' or ',' or '\'' or '"' or '\\' or '`' or '<' or '>'
                || c is '|' or '^' or '{' or '}' or '?' or '#' || char.IsSurrogate(c) || c == '\uFEFF')
                return invalid;

        var sep = s.IndexOf("://", StringComparison.Ordinal);
        if (sep <= 0) return invalid;
        var m = SourceRx().Match(s[..sep].ToLowerInvariant() + s[sep..]);
        if (!m.Success) return invalid;

        var scheme = m.Groups["scheme"].Value;
        var wildcard = m.Groups["wild"].Success;
        if (scheme is not ("https" or "http")) return invalid;

        string host;
        try
        {
            host = Idn.GetAscii(m.Groups["host"].Value.ToLowerInvariant()).ToLowerInvariant();
        }
        catch (ArgumentException)
        {
            return invalid;
        }
        if (host.Length > 253) return invalid;
        var labels = host.Split('.');
        if (labels.Any(l => !LabelRx().IsMatch(l))) return invalid;
        var ipv4 = labels.All(l => l.All(char.IsAsciiDigit));
        if (ipv4 && (wildcard || labels.Length != 4 || labels.Any(l => l.Length > 3 || int.Parse(l, CultureInfo.InvariantCulture) > 255)))
            return invalid;
        if (!ipv4 && labels[^1].All(char.IsAsciiDigit)) return invalid; // "1.2.3" and the like
        var localhost = host is "localhost" or "127.0.0.1";
        // A wildcard needs a registrable name under it (*.example.com, not *.com); other hosts need a dot.
        if (wildcard ? labels.Length < 2 : labels.Length < 2 && !localhost) return invalid;
        if (scheme == "http" && (wildcard || !localhost)) return (null, $"csp.source_insecure|{Echo(s)}");

        var port = "";
        if (m.Groups["port"].Success)
        {
            var p = int.Parse(m.Groups["port"].Value, CultureInfo.InvariantCulture);
            if (p is < 1 or > 65535) return invalid;
            if (!(scheme == "https" && p == 443) && !(scheme == "http" && p == 80)) port = $":{p}";
        }

        var path = m.Groups["path"].Success ? m.Groups["path"].Value : "";
        if (!PathRx().IsMatch(path) || path.Contains("//", StringComparison.Ordinal)) return invalid;
        if (path == "/") path = "";

        var value = $"{scheme}://{(wildcard ? "*." : "")}{host}{port}{path}";
        return value.Length > MaxLength ? (null, $"csp.source_too_long|{MaxLength}") : (value, null);
    }

    /// <summary>
    /// Every directive's entries checked and normalized, duplicates dropped. Errors are keyed by
    /// directive (unknown directives under "sources").
    /// </summary>
    public static (Dictionary<string, string[]> Sources, Dictionary<string, string[]> Errors) Validate(
        IReadOnlyDictionary<string, string[]?>? input)
    {
        var sources = Directives.ToDictionary(d => d, _ => Array.Empty<string>());
        var errors = new Dictionary<string, string[]>();
        foreach (var (directive, entries) in input ?? new Dictionary<string, string[]?>())
        {
            if (!IsDirective(directive))
            {
                errors["sources"] = [$"csp.directive|{Echo(directive)}"];
                continue;
            }
            var list = new List<string>();
            var problems = new List<string>();
            foreach (var entry in entries ?? [])
            {
                if (string.IsNullOrWhiteSpace(entry)) continue;
                var (value, error) = Normalize(entry);
                if (error is not null) problems.Add(error);
                else if (!list.Contains(value!)) list.Add(value!);
            }
            if (list.Count > MaxPerDirective) problems.Add($"csp.too_many|{MaxPerDirective}");
            if (problems.Count > 0) errors[directive] = [.. problems.Distinct()];
            else sources[directive] = [.. list];
        }
        return (sources, errors);
    }

    /// <summary>A value quoted back in an error code: no separators or control characters, cut short.</summary>
    public static string Echo(string s)
    {
        var sb = new StringBuilder();
        foreach (var c in s)
        {
            if (sb.Length >= 80) { sb.Append('…'); break; }
            sb.Append(char.IsControl(c) || c == '|' ? '?' : c);
        }
        return sb.ToString();
    }
}
