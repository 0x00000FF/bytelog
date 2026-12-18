using System.Text;

namespace Bytelog.Api.Text;

/// <summary>
/// Content is plain text only: no HTML, no Markdown. It is stored as typed and must be rendered
/// as text (escaped), never as markup. Normalization only removes things that are never meaningful
/// in plain text and that cause trouble downstream.
/// </summary>
public static class PlainText
{
    /// <summary>
    /// CRLF/CR → LF; drops control characters (NUL included, which Postgres rejects) except LF and TAB;
    /// drops Unicode bidi embedding/override/isolate controls (spoofing, "Trojan Source");
    /// drops unpaired surrogates; applies NFC. Single-line mode folds LF/TAB to spaces and trims.
    /// </summary>
    public static string Normalize(string? input, bool singleLine = false)
    {
        if (string.IsNullOrEmpty(input)) return "";

        var sb = new StringBuilder(input.Length);
        for (var i = 0; i < input.Length; i++)
        {
            var ch = input[i];
            if (ch == '\r')
            {
                if (i + 1 < input.Length && input[i + 1] == '\n') i++;
                ch = '\n';
            }

            if (ch is '\n' or '\t')
            {
                sb.Append(singleLine ? ' ' : ch);
                continue;
            }
            if (char.IsHighSurrogate(ch))
            {
                if (i + 1 < input.Length && char.IsLowSurrogate(input[i + 1]))
                {
                    sb.Append(ch).Append(input[++i]);
                }
                continue;
            }
            if (char.IsLowSurrogate(ch) || char.IsControl(ch) || IsBidiControl(ch)) continue;

            sb.Append(ch);
        }

        var result = sb.ToString().Normalize(NormalizationForm.FormC);
        return singleLine ? result.Trim() : result.TrimEnd();
    }

    /// <summary>Length in user-perceived characters (grapheme clusters), not UTF-16 code units.</summary>
    public static int Length(string s) => System.Globalization.StringInfo.ParseCombiningCharacters(s).Length;

    private static bool IsBidiControl(char ch) =>
        ch is >= '\u202A' and <= '\u202E' or >= '\u2066' and <= '\u2069';
}
