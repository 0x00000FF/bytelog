namespace Bytelog.Api.LinkPreviews;

/// <summary>Which URLs a link preview may read, and their normal form (the cache key).</summary>
public static class LinkUrl
{
    public const int MaxLength = 2048;

    /// <summary>
    /// http(s) only, no user name or password, the scheme's default port (any port when
    /// <paramref name="anyPort"/>, which only the Development allowlist turns on). The normal form
    /// has a lower-case scheme and host (IDN as punycode), no default port and no fragment.
    /// Errors: <c>link.invalid_url</c> (not a usable web address) or <c>link.blocked</c> (a port
    /// other than the default).
    /// </summary>
    public static bool TryNormalize(string? raw, bool anyPort, out Uri uri, out string error)
    {
        uri = null!;
        error = "link.invalid_url";
        var s = raw?.Trim();
        if (string.IsNullOrEmpty(s) || s.Length > MaxLength) return false;
        if (s.Any(c => char.IsControl(c) || c == ' ')) return false;
        if (!Uri.TryCreate(s, UriKind.Absolute, out var parsed)) return false;
        return TryNormalize(parsed, anyPort, out uri, out error);
    }

    public static bool TryNormalize(Uri parsed, bool anyPort, out Uri uri, out string error)
    {
        uri = null!;
        error = "link.invalid_url";
        if (!parsed.IsAbsoluteUri) return false;
        if (parsed.Scheme != Uri.UriSchemeHttp && parsed.Scheme != Uri.UriSchemeHttps) return false;
        if (!string.IsNullOrEmpty(parsed.UserInfo)) return false;
        if (parsed.HostNameType is not (UriHostNameType.Dns or UriHostNameType.IPv4 or UriHostNameType.IPv6)) return false;
        var host = parsed.IdnHost.TrimEnd('.');
        if (host.Length == 0) return false;
        if (!parsed.IsDefaultPort && !anyPort)
        {
            error = "link.blocked";
            return false;
        }

        var hostPart = parsed.HostNameType == UriHostNameType.IPv6 ? $"[{host.Trim('[', ']')}]" : host.ToLowerInvariant();
        var port = parsed.IsDefaultPort ? "" : $":{parsed.Port}";
        var normal = $"{parsed.Scheme}://{hostPart}{port}{parsed.GetComponents(UriComponents.PathAndQuery, UriFormat.UriEscaped)}";
        if (normal.Length > MaxLength || !Uri.TryCreate(normal, UriKind.Absolute, out var result)) return false;
        uri = result;
        error = "";
        return true;
    }

    /// <summary>The cache key: the normal form as text.</summary>
    public static string Key(Uri normal) => normal.AbsoluteUri;
}
