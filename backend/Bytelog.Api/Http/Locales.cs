namespace Bytelog.Api.Http;

/// <summary>The reader's language, chosen like the frontend does: the language cookie, then Accept-Language, then Korean.</summary>
public static class Locales
{
    public static readonly string[] Supported = ["ko", "en", "ja"];
    public const string Cookie = "bytelog-lang";

    public static string Of(HttpContext ctx)
    {
        if (ctx.Request.Cookies.TryGetValue(Cookie, out var c) && Supported.Contains(c)) return c;
        var ranked = ctx.Request.Headers.AcceptLanguage.ToString()
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select((part, i) =>
            {
                var bits = part.Split(';');
                var q = bits.Skip(1).Select(b => b.Trim()).FirstOrDefault(b => b.StartsWith("q="));
                return (Lang: bits[0].Split('-')[0].ToLowerInvariant(), Q: q is null ? 1.0 : double.TryParse(q[2..], System.Globalization.CultureInfo.InvariantCulture, out var v) ? v : 0, I: i);
            })
            .Where(x => x.Q > 0)
            .OrderByDescending(x => x.Q).ThenBy(x => x.I);
        return ranked.Select(x => x.Lang).FirstOrDefault(Supported.Contains) ?? "ko";
    }

    /// <summary>The site's public origin: the Site URL setting, or this request's origin behind the trusted proxy.</summary>
    public static string Origin(HttpContext ctx, string? siteUrl) =>
        siteUrl is { Length: > 0 } ? new Uri(siteUrl).GetLeftPart(UriPartial.Authority) : $"{ctx.Request.Scheme}://{ctx.Request.Host}";
}
