using System.Net;
using System.Net.Sockets;
using System.Text.Json;

namespace Bytelog.Api.Http;

/// <summary>
/// What a write request says about its sender, stored with every revision: address, user agent,
/// languages, referer and User-Agent Client Hints (Sec-CH-UA*).
/// </summary>
public sealed record RequestMeta(string? Ip, string? UserAgent, string? AcceptLanguage, string? Referer, string? ClientHintsJson)
{
    public static readonly RequestMeta None = new(null, null, null, null, null);

    public static RequestMeta From(HttpContext ctx)
    {
        var ip = ctx.Connection.RemoteIpAddress;
        if (ip is { IsIPv4MappedToIPv6: true }) ip = ip.MapToIPv4();
        var h = ctx.Request.Headers;
        var hints = h.Where(kv => kv.Key.StartsWith("Sec-CH-UA", StringComparison.OrdinalIgnoreCase))
            .Take(20)
            .ToDictionary(kv => kv.Key.ToLowerInvariant(), kv => Cap(kv.Value.ToString(), 300));
        return new RequestMeta(
            ip?.ToString(),
            Cap(h.UserAgent.ToString(), 1000),
            Cap(h.AcceptLanguage.ToString(), 200),
            Cap(h.Referer.ToString(), 2000),
            hints.Count > 0 ? JsonSerializer.Serialize(hints) : null);
    }

    private static string? Cap(string? s, int max) => string.IsNullOrEmpty(s) ? null : s.Length > max ? s[..max] : s;

    /// <summary>"192.168.*.*" for IPv4, "2001:db8:*:*" for IPv6: enough to tell people apart, not to find them.</summary>
    public static string Mask(string? ip)
    {
        if (ip is null || !IPAddress.TryParse(ip, out var a)) return "*.*.*.*";
        if (a.IsIPv4MappedToIPv6) a = a.MapToIPv4();
        if (a.AddressFamily == AddressFamily.InterNetwork)
        {
            var b = a.GetAddressBytes();
            return $"{b[0]}.{b[1]}.*.*";
        }
        var bytes = a.GetAddressBytes();
        return $"{(bytes[0] << 8 | bytes[1]):x}:{(bytes[2] << 8 | bytes[3]):x}:*:*";
    }
}
