using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using Bytelog.Api.Text;
using Bytelog.Api.Translation;

namespace Bytelog.Api.Langpacks;

/// <param name="Suggestions">Texts by key, checked like a save would check them.</param>
/// <param name="Rejected">Keys the reply had nothing usable for (missing, placeholders, markup).</param>
/// <param name="Error">The call failed: an error code (llm.rate_limited, llm.error, …).</param>
public sealed record LangpackFillOutcome(Dictionary<string, string> Suggestions, List<LangpackIssue> Rejected, string? Error);

/// <summary>
/// Asks the admin's LLM to translate a pack's missing texts from their reference texts. The texts go
/// as a structured document (the translators' segment form), each placeholder as a <c>&lt;code id="N"/&gt;</c>
/// the model must keep, and come back checked: placeholders as in the reference, no markup.
/// </summary>
public sealed partial class LangpackFiller(LlmTranslator translator)
{
    public async Task<LangpackFillOutcome> FillAsync(LlmTarget target, string from, string to, IReadOnlyList<string> keys,
        IReadOnlyDictionary<string, string> reference, IReadOnlySet<string> plural, CancellationToken ct)
    {
        var items = keys.Select(k => (Key: k, Text: LangpackRules.ReferenceFor(k, reference, plural)))
            .Where(x => x.Text is not null).Select(x => (x.Key, Text: x.Text!)).ToList();
        if (items.Count == 0) return new([], [], null);

        var body = BuildBody(items.Select(i => i.Text).ToList(), out var codes);
        var outcome = await translator.TranslateAsync(target, from, to, null, body, ct);
        if (!outcome.Ok) return new([], [], outcome.RetryLater ? "llm.rate_limited" : outcome.Error ?? "llm.error");

        var parts = ParseBody(outcome.Body, codes);
        var replies = new Dictionary<string, string>();
        var rejected = new List<LangpackIssue>();
        for (var i = 0; i < items.Count; i++)
        {
            if (parts.TryGetValue(i + 1, out var text) && text is not null) replies[items[i].Key] = text;
            else rejected.Add(new LangpackIssue(LangpackRules.PathOf(items[i].Key), "missing"));
        }
        var (clean, issues) = LangpackRules.Validate(replies, keys.ToHashSet(), reference, plural);
        rejected.AddRange(issues);
        return new(clean, rejected, null);
    }

    [GeneratedRegex(@"\{([A-Za-z0-9_]+)\}")]
    private static partial Regex Placeholder();

    [GeneratedRegex("""<seg id="(\d+)">(.*?)</seg>""", RegexOptions.Singleline)]
    private static partial Regex Segment();

    [GeneratedRegex("""<code id="(\d+)"\s*/>""")]
    private static partial Regex Code();

    private static string Escape(string s) => s.Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;");

    /// <summary>
    /// The texts as segments 1…n, a blank line apart; placeholders become numbered code tags
    /// (<paramref name="codes"/>: number → placeholder name).
    /// </summary>
    internal static string BuildBody(IReadOnlyList<string> texts, out Dictionary<int, string> codes)
    {
        var map = new Dictionary<int, string>();
        var sb = new StringBuilder();
        for (var i = 0; i < texts.Count; i++)
        {
            if (i > 0) sb.Append("\n\n");
            sb.Append("<seg id=\"").Append(i + 1).Append("\">");
            var last = 0;
            foreach (Match m in Placeholder().Matches(texts[i]))
            {
                sb.Append(Escape(texts[i][last..m.Index]));
                var n = map.Count + 1;
                map[n] = m.Groups[1].Value;
                sb.Append("<code id=\"").Append(n).Append("\"/>");
                last = m.Index + m.Length;
            }
            sb.Append(Escape(texts[i][last..])).Append("</seg>");
        }
        codes = map;
        return sb.ToString();
    }

    /// <summary>
    /// The reply's texts by segment number, code tags back as placeholders. A segment with an unknown
    /// code tag comes back as null; other tags are left for the check (markup) to refuse.
    /// </summary>
    internal static Dictionary<int, string?> ParseBody(string body, IReadOnlyDictionary<int, string> codes)
    {
        var result = new Dictionary<int, string?>();
        foreach (Match seg in Segment().Matches(body))
        {
            if (!int.TryParse(seg.Groups[1].Value, out var id) || result.ContainsKey(id)) continue;
            var ok = true;
            var text = Code().Replace(seg.Groups[2].Value, m =>
            {
                if (int.TryParse(m.Groups[1].Value, out var n) && codes.TryGetValue(n, out var name)) return "{" + name + "}";
                ok = false;
                return "";
            });
            if (!ok) { result[id] = null; continue; }
            // Markup the model added stays in (decoded): the check that follows refuses it as markup.
            var plain = PlainText.Normalize(WebUtility.HtmlDecode(text), singleLine: true);
            result[id] = plain.Length == 0 ? null : plain;
        }
        return result;
    }
}
