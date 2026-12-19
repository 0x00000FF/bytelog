using System.Text.Json;

namespace Bytelog.Api.Langpacks;

/// <param name="Next">The pack's texts after the import.</param>
public sealed record LangpackImportPlan(Dictionary<string, string> Next, int Added, int Changed, int Removed, int Unchanged,
    List<LangpackIssue> Issues);

/// <summary>
/// Pack files: <c>{ "format": "bytelog-langpack", "version": 1, "code", "name", "base", "messages": { … } }</c>,
/// what the admin exports. A bare object of texts is read too.
/// </summary>
public static class LangpackFile
{
    public const string Format = "bytelog-langpack";

    /// <summary>
    /// The file's texts (and the code it names, if any). False when it is not a pack file: not JSON,
    /// not an object, too big, too deep, too many texts. Values that are not text become issues.
    /// </summary>
    public static bool TryRead(string? content, out Dictionary<string, string> texts, out string? fileCode, out List<LangpackIssue> issues)
    {
        texts = [];
        fileCode = null;
        issues = [];
        if (string.IsNullOrWhiteSpace(content) || content.Length > LangpackRules.MaxBytes) return false;
        JsonDocument doc;
        try
        {
            doc = JsonDocument.Parse(content, new JsonDocumentOptions { MaxDepth = LangpackRules.MaxDepth + 2 });
        }
        catch (JsonException)
        {
            return false;
        }
        using (doc)
        {
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return false;
            var tree = root;
            if (root.TryGetProperty("format", out var format))
            {
                if (format.ValueKind != JsonValueKind.String || format.GetString() != Format
                    || !root.TryGetProperty("messages", out tree) || tree.ValueKind != JsonValueKind.Object)
                    return false;
                if (root.TryGetProperty("code", out var c) && c.ValueKind == JsonValueKind.String && LangCode.TryNormalize(c.GetString(), out var code, out _))
                    fileCode = code;
            }
            return LangpackRules.TryFlatten(tree, out texts, issues);
        }
    }

    /// <summary>
    /// What importing <paramref name="file"/> into a pack with <paramref name="current"/> texts does:
    /// the file's texts replace the pack's, except that where the file has a text wrong (unknown key,
    /// placeholders that don't match, markup) the pack keeps its own. Counts are against the current texts.
    /// </summary>
    public static LangpackImportPlan Plan(IReadOnlyDictionary<string, string> current, IReadOnlyDictionary<string, string> file,
        IEnumerable<LangpackIssue> readIssues, IReadOnlySet<string> known, IReadOnlyDictionary<string, string> reference, IReadOnlySet<string> plural)
    {
        var (clean, invalid) = LangpackRules.Validate(file, known, reference, plural);
        var issues = readIssues.Concat(invalid).ToList();
        var next = new Dictionary<string, string>(clean);
        foreach (var issue in issues)
        {
            var key = LangpackRules.KeyOf(issue.Key);
            if (current.TryGetValue(key, out var kept)) next[key] = kept;
        }
        int added = 0, changed = 0, unchanged = 0;
        foreach (var (k, v) in clean)
        {
            if (!current.TryGetValue(k, out var old)) added++;
            else if (old == v) unchanged++;
            else changed++;
        }
        var removed = current.Keys.Count(k => !next.ContainsKey(k));
        return new LangpackImportPlan(next, added, changed, removed, unchanged, issues);
    }
}
