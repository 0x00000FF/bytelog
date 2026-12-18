using System.Net;
using System.Net.Sockets;

namespace Bytelog.Api.Http;

public static class ClientAddress
{
    /// <summary>
    /// A stable key for "who is calling" in rate limits: the IPv4 address, or the /64 prefix for
    /// IPv6 (one subscriber usually owns a whole /64, so per-address limits would be trivial to dodge).
    /// Relies on forwarded-headers middleware having set RemoteIpAddress from a trusted proxy.
    /// </summary>
    public static string Key(HttpContext ctx)
    {
        var ip = ctx.Connection.RemoteIpAddress;
        if (ip is null) return "unknown";
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (ip.AddressFamily != AddressFamily.InterNetworkV6) return ip.ToString();

        var bytes = ip.GetAddressBytes();
        Array.Clear(bytes, 8, 8);
        return new IPAddress(bytes) + "/64";
    }
}
