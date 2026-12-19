using System.Globalization;

namespace Bytelog.Api.Langpacks;

/// <summary>
/// Language codes of packs: BCP 47 tags of the form language[-Script][-REGION][-variant…]
/// ("fr", "zh-Hant", "es-419", "sr-Latn-RS"), in canonical case. Extensions and private use are
/// not taken; nor are codes that name no language, or that would clash with a page's address.
/// </summary>
public static class LangCode
{
    public const int MaxLength = 35;

    /// <summary>The packs the site comes with; their texts are in the frontend's TypeScript.</summary>
    public static readonly string[] Builtin = ["ko", "en", "ja"];

    public static bool IsBuiltin(string? code) => code is not null && Builtin.Contains(code);

    /// <summary>
    /// Not languages (undetermined, multiple, none…), the private-use range qaa–qtz, and the first
    /// segments of the site's own addresses (a pack's code is also an address prefix: /fr/…).
    /// </summary>
    private static readonly HashSet<string> Reserved = new(StringComparer.OrdinalIgnoreCase)
    {
        "und", "mul", "mis", "zxx", "root",
        "me", "admin", "api", "setup", "login", "register", "search", "write", "category", "tags", "tag",
        "guestbook", "verify-email", "feed", "rss", "atom", "missing",
    };

    /// <summary>Scripts written right to left.</summary>
    private static readonly HashSet<string> RtlScripts = new(StringComparer.OrdinalIgnoreCase)
    {
        "Arab", "Hebr", "Thaa", "Syrc", "Nkoo", "Adlm", "Rohg", "Mand", "Samr", "Mend", "Yezi", "Aran", "Syre", "Syrj", "Syrn",
    };

    /// <summary>Languages written right to left unless a script says otherwise.</summary>
    private static readonly HashSet<string> RtlLanguages = new(StringComparer.OrdinalIgnoreCase)
    {
        "ar", "he", "iw", "fa", "ur", "ps", "sd", "ug", "yi", "ji", "dv", "ckb", "syr", "arc", "ks", "prs", "pnb", "glk", "mzn",
        "lrc", "bal", "bqi", "nqo", "sdh", "arz", "apc", "acm", "ary", "aeb", "ajp", "jrb", "lad", "azb", "khw", "bgn",
    };

    private static bool IsAlpha(string s) => s.All(char.IsAsciiLetter);
    private static bool IsDigits(string s) => s.All(char.IsAsciiDigit);
    private static bool IsAlnum(string s) => s.All(char.IsAsciiLetterOrDigit);

    /// <summary>
    /// The canonical form of <paramref name="raw"/> ("ZH_hant" → "zh-Hant"), or an error code:
    /// <c>langpack.code_invalid</c> (not a tag we take) or <c>langpack.code_reserved</c>.
    /// </summary>
    public static bool TryNormalize(string? raw, out string code, out string? error)
    {
        code = "";
        error = "langpack.code_invalid";
        var s = raw?.Trim().Replace('_', '-');
        if (string.IsNullOrEmpty(s) || s.Length > MaxLength || s.StartsWith('-') || s.EndsWith('-') || s.Contains("--")) return false;

        var parts = s.Split('-');
        var language = parts[0];
        if (language.Length is < 2 or > 3 || !IsAlpha(language)) return false;
        var outParts = new List<string> { language.ToLowerInvariant() };
        var i = 1;
        if (i < parts.Length && parts[i].Length == 4 && IsAlpha(parts[i]))
        {
            outParts.Add(char.ToUpperInvariant(parts[i][0]) + parts[i][1..].ToLowerInvariant());
            i++;
        }
        if (i < parts.Length && ((parts[i].Length == 2 && IsAlpha(parts[i])) || (parts[i].Length == 3 && IsDigits(parts[i]))))
        {
            outParts.Add(parts[i].ToUpperInvariant());
            i++;
        }
        var variants = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        for (; i < parts.Length; i++)
        {
            var v = parts[i];
            var isVariant = (v.Length is >= 5 and <= 8 && IsAlnum(v)) || (v.Length == 4 && char.IsAsciiDigit(v[0]) && IsAlnum(v));
            if (!isVariant || !variants.Add(v)) return false;   // extensions, private use, repeats
            outParts.Add(v.ToLowerInvariant());
        }

        var lang = outParts[0];
        if (Reserved.Contains(lang) || Reserved.Contains(s) || (lang.Length == 3 && string.CompareOrdinal(lang, "qaa") >= 0 && string.CompareOrdinal(lang, "qtz") <= 0))
        {
            error = "langpack.code_reserved";
            return false;
        }
        if (!IsKnownLanguage(lang)) return false;
        code = string.Join('-', outParts);
        error = null;
        return true;
    }

    /// <summary>A language the platform's locale data knows. Without locale data (invariant mode), any well-formed one.</summary>
    private static bool IsKnownLanguage(string language)
    {
        if (!HasLocaleData.Value) return true;
        try
        {
            var c = CultureInfo.GetCultureInfo(language, predefinedOnly: true);
            return !string.IsNullOrEmpty(c.Name);
        }
        catch (CultureNotFoundException)
        {
            return false;
        }
    }

    private static readonly Lazy<bool> HasLocaleData = new(() =>
    {
        try { return CultureInfo.GetCultureInfo("fr", predefinedOnly: true).EnglishName.StartsWith("French", StringComparison.Ordinal); }
        catch (CultureNotFoundException) { return false; }
    });

    /// <summary>"rtl" for languages written right to left (Arabic, Hebrew, Persian, Urdu…), else "ltr".</summary>
    public static string Direction(string code)
    {
        var parts = code.Split('-');
        var script = parts.Skip(1).FirstOrDefault(p => p.Length == 4 && IsAlpha(p));
        if (script is not null) return RtlScripts.Contains(script) ? "rtl" : "ltr";
        if (RtlLanguages.Contains(parts[0])) return "rtl";
        try
        {
            return CultureInfo.GetCultureInfo(code, predefinedOnly: true).TextInfo.IsRightToLeft ? "rtl" : "ltr";
        }
        catch (CultureNotFoundException)
        {
            return "ltr";
        }
    }

    /// <summary>The language's name in English, for prompts ("French", "Chinese (Traditional)"); the code when unknown.</summary>
    public static string EnglishName(string code)
    {
        switch (code)
        {
            case "ko": return "Korean";
            case "en": return "English";
            case "ja": return "Japanese";
        }
        try
        {
            var name = CultureInfo.GetCultureInfo(code, predefinedOnly: true).EnglishName;
            return string.IsNullOrWhiteSpace(name) || name.StartsWith("Unknown", StringComparison.Ordinal) ? code : name;
        }
        catch (CultureNotFoundException)
        {
            return code;
        }
    }
}
