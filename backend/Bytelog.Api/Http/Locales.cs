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

    /// <summary>
    /// The site's public origin: the Site URL setting, else the server's own (Site:Url, which the
    /// Docker deployment sets), and only then this request's. The request's Host is whatever the
    /// client sent, so a link mailed to someone must not depend on it wherever the address is known.
    /// </summary>
    public static string Origin(HttpContext ctx, string? siteUrl)
    {
        foreach (var known in new[] { siteUrl, ctx.RequestServices.GetService<IConfiguration>()?["Site:Url"] })
            if (Uri.TryCreate(known, UriKind.Absolute, out var u) && u.Scheme is "http" or "https")
                return u.GetLeftPart(UriPartial.Authority);
        return $"{ctx.Request.Scheme}://{ctx.Request.Host}";
    }
}
