namespace Bytelog.Api.Csp;

public sealed record CspHeader(string Name, string Value);

/// <summary>
/// The Content-Security-Policy of the site's pages, built in one place: the Next.js proxy gets it
/// from /api/site/csp with <see cref="NoncePlaceholder"/> where each request's nonce goes, and the
/// admin page shows the same text.
/// </summary>
public static class CspPolicy
{
    public const string NoncePlaceholder = "{nonce}";
    public const string ReportPath = "/api/csp-report";
    public const string ReportGroup = "csp";
    public const string HeaderName = "Content-Security-Policy";
    public const string ReportOnlyHeaderName = "Content-Security-Policy-Report-Only";

    /// <summary>For API responses and files Next.js serves without the proxy (feeds, icons).</summary>
    public const string Strict = "default-src 'none'; frame-ancestors 'none'";

    /// <param name="sources">Extra sources per directive (built-in ones first, then the admin's).</param>
    /// <param name="dev">Next.js development server: React needs eval, hot reload a WebSocket.</param>
    /// <param name="https">The site is served over https: upgrade stray http subresources, report through the Reporting API too.</param>
    /// <param name="reportOnly">Leave out what a report-only policy ignores (frame-ancestors, upgrade-insecure-requests).</param>
    public static string Build(IReadOnlyDictionary<string, string[]> sources, string nonce, bool dev, bool https, bool reportOnly = false)
    {
        string[] Extra(string d) => sources.TryGetValue(d, out var v) ? v : [];
        static string Join(IEnumerable<string> parts) => string.Join(' ', parts.Distinct());

        var directives = new List<string>
        {
            "default-src 'self'",
            // With 'strict-dynamic', scripts the page's own (nonced) scripts load are trusted too.
            $"script-src {Join(["'self'", $"'nonce-{nonce}'", "'strict-dynamic'", .. Extra("script-src"), .. dev ? ["'unsafe-eval'"] : Array.Empty<string>()])}",
            // React style attributes and Font Awesome's CSS are inline; a nonce here would turn 'unsafe-inline' off.
            $"style-src {Join(["'self'", "'unsafe-inline'", .. Extra("style-src")])}",
            $"img-src {Join(["'self'", "data:", "blob:", .. Extra("img-src")])}",
            $"font-src {Join(["'self'", "data:", .. Extra("font-src")])}",
            $"connect-src {Join(["'self'", .. Extra("connect-src"), .. dev ? ["ws:", "wss:"] : Array.Empty<string>()])}",
            $"media-src {Join(["'self'", .. Extra("media-src")])}",
            $"frame-src {(Extra("frame-src") is { Length: > 0 } frames ? Join(frames) : "'none'")}",
            "worker-src 'self' blob:",
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
        };
        if (!reportOnly)
        {
            directives.Add("frame-ancestors 'none'");
            if (https) directives.Add("upgrade-insecure-requests");
        }
        directives.Add($"report-uri {ReportPath}");
        // Chrome takes report-to over report-uri, but registers Reporting-Endpoints only on https pages:
        // over plain http (even localhost) its reports would go nowhere.
        if (https) directives.Add($"report-to {ReportGroup}");
        return string.Join("; ", directives);
    }

    /// <summary>
    /// The response headers of a page. X-Frame-Options keeps the site unframeable in report-only
    /// mode too, where frame-ancestors is not enforced. That mode sends no enforced CSP header at
    /// all: Next.js copies the proxy's response headers onto the request and reads the nonce from
    /// the request's Content-Security-Policy, so a second, nonce-less policy there would hide it.
    /// </summary>
    public static IReadOnlyList<CspHeader> Headers(string mode, IReadOnlyDictionary<string, string[]> sources, string nonce, bool dev, bool https)
    {
        var reportOnly = mode == CspRules.ReportOnly;
        List<CspHeader> headers =
        [
            new(reportOnly ? ReportOnlyHeaderName : HeaderName, Build(sources, nonce, dev, https, reportOnly)),
            new("X-Frame-Options", "DENY"),
        ];
        if (https) headers.Add(new("Reporting-Endpoints", $"{ReportGroup}=\"{ReportPath}\""));
        return headers;
    }

    /// <summary>Built-in and admin sources together, per directive.</summary>
    public static Dictionary<string, string[]> Merge(IReadOnlyDictionary<string, string[]> builtIn, IReadOnlyDictionary<string, string[]> admin) =>
        CspRules.Directives.ToDictionary(d => d, d => (builtIn.GetValueOrDefault(d) ?? []).Concat(admin.GetValueOrDefault(d) ?? []).Distinct().ToArray());
}
