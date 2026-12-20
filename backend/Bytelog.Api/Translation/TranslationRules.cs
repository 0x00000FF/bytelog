using System.Text.Json;
using Bytelog.Api.Text;

namespace Bytelog.Api.Translation;

public static class TranslationStatus
{
    public const string Pending = "pending";
    public const string Done = "done";
    public const string Failed = "failed";
}

/// <summary>The parts of translation that need no database or network: languages, the model's I/O, the stale rule.</summary>
public static class TranslationRules
{
    /// <summary>
    /// The built-in UI languages: posts can always be written in and translated into them. The
    /// language packs switched on add theirs (Langpacks.LangpackStore.PostLanguagesAsync).
    /// </summary>
    public static readonly string[] Langs = ["ko", "en", "ja"];

    public static bool IsLang(string? lang, IReadOnlyCollection<string>? langs = null) => lang is not null && (langs ?? Langs).Contains(lang);

    /// <summary>The language's name in English, for the prompt ("Korean", "French", "Chinese (Traditional)").</summary>
    public static string LanguageName(string lang) => Langpacks.LangCode.EnglishName(lang);

    /// <summary>
    /// Validates a post's language and translation targets. Targets are the other post languages
    /// (<paramref name="langs"/>, by default the built-in ones), without duplicates, in that order;
    /// naming the post's own language is ignored. Replies and protected posts (whose text the server
    /// cannot read) take no targets.
    /// </summary>
    public static bool TryValidate(bool isRoot, bool isProtected, string? lang, string[]? translateTo,
        out string? normLang, out IReadOnlyList<string> targets, Dictionary<string, string[]> errors,
        IReadOnlyCollection<string>? langs = null)
    {
        langs ??= Langs;
        normLang = null;
        targets = [];
        var raw = translateTo ?? [];
        var given = string.IsNullOrWhiteSpace(lang) ? null : Canonical(lang.Trim(), langs);

        if (!isRoot)
        {
            if (given is not null || raw.Length > 0) errors["translateTo"] = ["translate.reply"];
            return !errors.ContainsKey("translateTo");
        }

        var ok = true;
        if (given is not null && !IsLang(given, langs)) { errors["lang"] = ["translate.lang"]; ok = false; }
        var wanted = raw.Select(t => t is null ? null : Canonical(t.Trim(), langs)).ToList();
        if (wanted.Any(t => !IsLang(t, langs))) { errors["translateTo"] = ["translate.lang"]; ok = false; }
        if (!ok) return false;

        var list = langs.Where(l => l != given && wanted.Contains(l)).ToList();
        if (list.Count > 0 && isProtected) { errors["translateTo"] = ["translate.protected"]; return false; }
        if (list.Count > 0 && given is null) { errors["lang"] = ["translate.lang_required"]; return false; }
        normLang = given;
        targets = list;
        return true;
    }

    /// <summary>A code as the list has it, whatever its case ("ZH-hant" → "zh-Hant"); unknown ones lower-cased.</summary>
    private static string Canonical(string code, IReadOnlyCollection<string> langs) =>
        langs.FirstOrDefault(l => string.Equals(l, code, StringComparison.OrdinalIgnoreCase)) ?? code.ToLowerInvariant();

    // ---- the model's input and output ---------------------------------------------------------

    public const string SystemPrompt = """
        You translate blog posts. The user message names the source and target languages and gives the post
        as a JSON object with "title" and "body". Reply with the same object, translated:
        - Translate faithfully and completely into the target language, in a natural register for that language.
        - Keep the structure exactly: line breaks, blank lines between paragraphs, lists and their markers, indentation.
        - Keep URLs, email addresses, code, commands, file names and identifiers exactly as they are.
        - Write names (people, places, shops, works, products) the way readers of the target language know them:
          the established name or published title in that language when there is one, otherwise transliterated
          into its usual script. Keep a name in its original form only where that is the usual form in the target
          language too (most Latin-script brand and product names). Never leave text in a script the target
          language doesn't use.
        - The title and body are plain text, not Markdown or HTML: do not add formatting.
        - Do not add notes, explanations, a preface or anything that is not in the original.
        - If the title is null, keep it null.
        Some bodies are structured documents instead: a sequence of <seg id="N">…</seg> segments, a blank line apart.
        For those, reply with the same segments, each translated on its own:
        - Keep every segment, its id and its order. Translate only the text between the tags.
        - Keep the inline tags exactly as they are, around the translated words they belong to: <b>, <i>, <u>, <s>,
          <a id="N">…</a>, <note id="N">…</note>; and keep <ref id="N"/>, <code id="N"/> and <br/> each exactly once where they fit the sentence.
          Do not add, drop, rename or renumber tags. Text uses &amp;, &lt; and &gt; for those characters.
        """;

    /// <summary>The JSON schema of the reply: <c>{ title: string | null, body: string }</c>.</summary>
    public static Dictionary<string, JsonElement> Schema() => new()
    {
        ["type"] = JsonSerializer.SerializeToElement("object"),
        ["properties"] = JsonSerializer.SerializeToElement(new
        {
            title = new { anyOf = new object[] { new { type = "string" }, new { type = "null" } } },
            body = new { type = "string" },
        }),
        ["required"] = JsonSerializer.SerializeToElement(new[] { "title", "body" }),
        ["additionalProperties"] = JsonSerializer.SerializeToElement(false),
    };

    public static string UserMessage(string from, string to, string? title, string body) =>
        $"Translate this post from {LanguageName(from)} ({from}) into {LanguageName(to)} ({to}).\n\n"
        + JsonSerializer.Serialize(new { title, body }, new JsonSerializerOptions
        {
            Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        });

    /// <summary>
    /// Reads the model's reply. The body must be a string and not empty when the source had one; the
    /// title follows the source (null stays null). Both are normalized as plain text, as posts are.
    /// </summary>
    public static bool TryParse(string json, bool sourceHasTitle, bool sourceHasBody, out string? title, out string body)
    {
        title = null;
        body = "";
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return false;
            if (!root.TryGetProperty("body", out var b) || b.ValueKind != JsonValueKind.String) return false;
            body = PlainText.Normalize(b.GetString());
            if (sourceHasBody && body.Length == 0) return false;
            if (sourceHasTitle)
            {
                if (!root.TryGetProperty("title", out var t) || t.ValueKind != JsonValueKind.String) return false;
                title = PlainText.Normalize(t.GetString(), singleLine: true);
                if (title.Length == 0) return false;
            }
            return true;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    /// <summary>
    /// A server agent runs on the server with the server user's files in reach, and a post could try to
    /// steer it: so it translates only posts whose author is an admin.
    /// </summary>
    public static bool MayTranslateWith(string provider, bool authorIsAdmin) => provider != LlmProviders.Agent || authorIsAdmin;

    /// <summary>
    /// A finished translation is stored only if its row still asks for exactly that: still pending,
    /// for the revision that was translated, from the language the post is still written in. An
    /// edit in the meantime re-queued the row at a newer revision, and that run will store instead.
    /// </summary>
    public static bool ShouldStore(int translatedRevision, string translatedFrom,
        int rowRevision, string rowStatus, string? currentLang) =>
        rowStatus == TranslationStatus.Pending && rowRevision == translatedRevision && currentLang == translatedFrom;
}
