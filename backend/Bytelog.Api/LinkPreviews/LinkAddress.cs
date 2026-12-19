using System.Net;
using System.Net.Sockets;

namespace Bytelog.Api.LinkPreviews;

public enum AddressKind
{
    /// <summary>A globally routable unicast address: link previews may connect to it.</summary>
    Public,
    /// <summary>Loopback, RFC 1918, CGNAT or unique-local: only with the Development-only allowlist.</summary>
    Private,
    /// <summary>Never: link-local, metadata, multicast, reserved, documentation, tunnels, ...</summary>
    Blocked,
}

/// <summary>
/// Which addresses the server may connect to when it reads a page for a link preview (SSRF
/// protection). IPv6 is allowed only inside global unicast (2000::/3) minus its special ranges;
/// addresses that carry an IPv4 address (mapped, 6to4, NAT64) are judged by that address.
/// </summary>
public static class LinkAddress
{
    // Cloud metadata services: refused even with the Development allowlist on.
    private static readonly IPAddress[] Metadata =
    [
        IPAddress.Parse("169.254.169.254"), // AWS, GCP, Azure, OpenStack, ...
        IPAddress.Parse("100.100.100.200"), // Alibaba Cloud
        IPAddress.Parse("fd00:ec2::254"),   // AWS over IPv6
    ];

    public static bool IsAllowed(IPAddress ip, bool allowPrivate)
    {
        var kind = Classify(ip);
        return kind == AddressKind.Public || (allowPrivate && kind == AddressKind.Private);
    }

    public static AddressKind Classify(IPAddress ip)
    {
        if (ip.AddressFamily == AddressFamily.InterNetwork) return ClassifyV4(ip.GetAddressBytes());
        if (ip.AddressFamily != AddressFamily.InterNetworkV6) return AddressKind.Blocked;
        return ClassifyV6(ip.GetAddressBytes());
    }

    private static AddressKind ClassifyV4(byte[] b)
    {
        if (IsMetadata(b)) return AddressKind.Blocked;
        var a = b[0];
        return a switch
        {
            0 => AddressKind.Blocked,                                   // 0.0.0.0/8 "this network"
            10 => AddressKind.Private,                                  // 10.0.0.0/8
            127 => AddressKind.Private,                                 // loopback
            100 when (b[1] & 0xC0) == 64 => AddressKind.Private,        // 100.64.0.0/10 CGNAT
            169 when b[1] == 254 => AddressKind.Blocked,                // link-local
            172 when (b[1] & 0xF0) == 16 => AddressKind.Private,        // 172.16.0.0/12
            192 when b[1] == 168 => AddressKind.Private,                // 192.168.0.0/16
            192 when b[1] == 0 && b[2] == 0 => AddressKind.Blocked,     // 192.0.0.0/24 IETF protocol assignments
            192 when b[1] == 0 && b[2] == 2 => AddressKind.Blocked,     // TEST-NET-1
            192 when b[1] == 88 && b[2] == 99 => AddressKind.Blocked,   // 6to4 relay anycast
            198 when (b[1] & 0xFE) == 18 => AddressKind.Blocked,        // 198.18.0.0/15 benchmarking
            198 when b[1] == 51 && b[2] == 100 => AddressKind.Blocked,  // TEST-NET-2
            203 when b[1] == 0 && b[2] == 113 => AddressKind.Blocked,   // TEST-NET-3
            >= 224 => AddressKind.Blocked,                              // multicast, 240/4 reserved, broadcast
            _ => AddressKind.Public,
        };
    }

    private static AddressKind ClassifyV6(byte[] b)
    {
        if (IsMetadata(b)) return AddressKind.Blocked;

        // ::/96 — unspecified, loopback, IPv4-compatible (deprecated): only ::1 is anything but blocked.
        if (AllZero(b, 0, 12))
        {
            if (AllZero(b, 12, 3) && b[15] == 1) return AddressKind.Private; // ::1
            return AddressKind.Blocked;                                       // ::, ::a.b.c.d
        }
        // ::ffff:0:0/96 IPv4-mapped: the socket talks IPv4 to the embedded address.
        if (AllZero(b, 0, 10) && b[10] == 0xFF && b[11] == 0xFF) return ClassifyV4(b[12..16]);
        // 64:ff9b::/96 NAT64 (well-known prefix): reaches the embedded IPv4 address through a translator.
        if (b[0] == 0x00 && b[1] == 0x64 && b[2] == 0xFF && b[3] == 0x9B && AllZero(b, 4, 8))
            return Translated(b[12..16]);
        // 64:ff9b:1::/48 local-use NAT64: local by definition.
        if (b[0] == 0x00 && b[1] == 0x64 && b[2] == 0xFF && b[3] == 0x9B && b[4] == 0x00 && b[5] == 0x01)
            return AddressKind.Blocked;
        // 2002::/16 6to4: the next 32 bits are the IPv4 address of the tunnel end.
        if (b[0] == 0x20 && b[1] == 0x02) return Translated(b[2..6]);
        // fc00::/7 unique-local
        if ((b[0] & 0xFE) == 0xFC) return AddressKind.Private;
        // Outside 2000::/3 (global unicast): link-local fe80::/10, site-local fec0::/10, multicast ff00::/8,
        // discard 100::/64, and everything unassigned.
        if ((b[0] & 0xE0) != 0x20) return AddressKind.Blocked;
        // 2001::/23 IETF protocol assignments: Teredo 2001::/32, benchmarking 2001:2::/48, ORCHID, ...
        if (b[0] == 0x20 && b[1] == 0x01 && (b[2] & 0xFE) == 0x00) return AddressKind.Blocked;
        // 2001:db8::/32 documentation
        if (b[0] == 0x20 && b[1] == 0x01 && b[2] == 0x0D && b[3] == 0xB8) return AddressKind.Blocked;
        // 3fff::/20 documentation (RFC 9637)
        if (b[0] == 0x3F && b[1] == 0xFF && (b[2] & 0xF0) == 0x00) return AddressKind.Blocked;
        return AddressKind.Public;
    }

    /// <summary>An IPv4 address reached through a translator or tunnel: public ones only.</summary>
    private static AddressKind Translated(byte[] v4) =>
        ClassifyV4(v4) == AddressKind.Public ? AddressKind.Public : AddressKind.Blocked;

    private static bool IsMetadata(byte[] b)
    {
        foreach (var m in Metadata)
            if (m.GetAddressBytes().AsSpan().SequenceEqual(b)) return true;
        return false;
    }

    private static bool AllZero(byte[] b, int start, int count)
    {
        for (var i = start; i < start + count; i++)
            if (b[i] != 0) return false;
        return true;
    }
}
