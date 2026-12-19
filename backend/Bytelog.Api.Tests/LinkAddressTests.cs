using System.Net;
using Bytelog.Api.LinkPreviews;

namespace Bytelog.Api.Tests;

public class LinkAddressTests
{
    [Theory]
    // IPv4 "this network", loopback, private, CGNAT, link-local, reserved, multicast, broadcast
    [InlineData("0.0.0.0")]
    [InlineData("0.1.2.3")]
    [InlineData("169.254.0.1")]
    [InlineData("169.254.169.254")]
    [InlineData("100.100.100.200")]
    [InlineData("192.0.0.8")]
    [InlineData("192.0.2.1")]
    [InlineData("198.51.100.7")]
    [InlineData("203.0.113.9")]
    [InlineData("192.88.99.1")]
    [InlineData("198.18.0.1")]
    [InlineData("198.19.255.255")]
    [InlineData("224.0.0.1")]
    [InlineData("239.255.255.250")]
    [InlineData("240.0.0.1")]
    [InlineData("255.255.255.255")]
    // IPv6 unspecified, IPv4-compatible, link-local, site-local, multicast, discard, documentation
    [InlineData("::")]
    [InlineData("::127.0.0.1")]
    [InlineData("::8.8.8.8")]
    [InlineData("fe80::1")]
    [InlineData("febf::1")]
    [InlineData("fec0::1")]
    [InlineData("ff02::1")]
    [InlineData("ff05::2")]
    [InlineData("100::1")]
    [InlineData("2001:db8::1")]
    [InlineData("3fff::1")]
    [InlineData("fd00:ec2::254")]
    // Teredo and the rest of 2001::/23
    [InlineData("2001::1")]
    [InlineData("2001:0:4136:e378:8000:63bf:3fff:fdd2")]
    [InlineData("2001:2::1")]
    [InlineData("2001:10::1")]
    // IPv4-mapped forms of blocked addresses
    [InlineData("::ffff:169.254.169.254")]
    [InlineData("::ffff:0.0.0.0")]
    [InlineData("::ffff:224.0.0.1")]
    // 6to4 and NAT64 carrying non-public IPv4 addresses (private ones too)
    [InlineData("2002:7f00:1::1")]       // 127.0.0.1
    [InlineData("2002:0a00:0001::")]     // 10.0.0.1
    [InlineData("2002:c0a8:0101::1")]    // 192.168.1.1
    [InlineData("2002:a9fe:a9fe::")]     // 169.254.169.254
    [InlineData("64:ff9b::127.0.0.1")]
    [InlineData("64:ff9b::10.1.2.3")]
    [InlineData("64:ff9b::192.168.0.1")]
    [InlineData("64:ff9b::169.254.169.254")]
    [InlineData("64:ff9b:1::8.8.8.8")]   // local-use NAT64 prefix: local by definition
    [InlineData("64:ff9b:1::a00:1")]
    // outside global unicast
    [InlineData("4000::1")]
    [InlineData("::2")]
    public void Blocked_addresses_are_refused_even_with_the_development_allowlist(string ip)
    {
        var address = IPAddress.Parse(ip);
        Assert.Equal(AddressKind.Blocked, LinkAddress.Classify(address));
        Assert.False(LinkAddress.IsAllowed(address, allowPrivate: false));
        Assert.False(LinkAddress.IsAllowed(address, allowPrivate: true));
    }

    [Theory]
    [InlineData("127.0.0.1")]
    [InlineData("127.255.255.254")]
    [InlineData("10.0.0.1")]
    [InlineData("10.255.255.255")]
    [InlineData("172.16.0.1")]
    [InlineData("172.31.255.255")]
    [InlineData("192.168.0.1")]
    [InlineData("100.64.0.1")]
    [InlineData("100.127.255.255")]
    [InlineData("::1")]
    [InlineData("fc00::1")]
    [InlineData("fd12:3456:789a::1")]
    [InlineData("::ffff:127.0.0.1")]
    [InlineData("::ffff:10.0.0.5")]
    [InlineData("::ffff:192.168.1.1")]
    [InlineData("::ffff:172.16.0.1")]
    public void Private_addresses_are_refused_unless_the_development_allowlist_is_on(string ip)
    {
        var address = IPAddress.Parse(ip);
        Assert.Equal(AddressKind.Private, LinkAddress.Classify(address));
        Assert.False(LinkAddress.IsAllowed(address, allowPrivate: false));
        Assert.True(LinkAddress.IsAllowed(address, allowPrivate: true));
    }

    [Theory]
    [InlineData("8.8.8.8")]
    [InlineData("1.1.1.1")]
    [InlineData("93.184.216.34")]
    [InlineData("172.15.255.255")]   // just outside 172.16/12
    [InlineData("172.32.0.1")]
    [InlineData("100.63.255.255")]   // just outside 100.64/10
    [InlineData("100.128.0.1")]
    [InlineData("198.17.255.255")]   // just outside 198.18/15
    [InlineData("198.20.0.1")]
    [InlineData("169.253.1.1")]
    [InlineData("192.0.1.1")]
    [InlineData("223.255.255.255")]
    [InlineData("2606:4700:4700::1111")]
    [InlineData("2001:4860:4860::8888")]
    [InlineData("2a00:1450:4001:80b::200e")]
    [InlineData("::ffff:8.8.8.8")]
    [InlineData("2002:0808:0808::1")]   // 6to4 of 8.8.8.8
    [InlineData("64:ff9b::8.8.8.8")]    // NAT64 of 8.8.8.8
    public void Public_addresses_pass(string ip)
    {
        var address = IPAddress.Parse(ip);
        Assert.Equal(AddressKind.Public, LinkAddress.Classify(address));
        Assert.True(LinkAddress.IsAllowed(address, allowPrivate: false));
    }

    // ---- URLs --------------------------------------------------------------------------------

    [Theory]
    [InlineData("https://Example.COM/a/b?q=1#frag", "https://example.com/a/b?q=1")]
    [InlineData("  http://example.com  ", "http://example.com/")]
    [InlineData("https://example.com:443/x", "https://example.com/x")]
    [InlineData("http://example.com:80/", "http://example.com/")]
    [InlineData("https://한국.example/경로", "https://xn--3e0b707e.example/%EA%B2%BD%EB%A1%9C")]
    [InlineData("https://example.com./", "https://example.com/")]
    [InlineData("http://[2606:4700:4700::1111]/", "http://[2606:4700:4700::1111]/")]
    [InlineData("http://8.8.8.8/", "http://8.8.8.8/")]
    public void Urls_are_normalized(string raw, string expected)
    {
        Assert.True(LinkUrl.TryNormalize(raw, anyPort: false, out var uri, out var error), error);
        Assert.Equal(expected, LinkUrl.Key(uri));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("example.com")]
    [InlineData("/relative/path")]
    [InlineData("ftp://example.com/")]
    [InlineData("file:///etc/passwd")]
    [InlineData("javascript:alert(1)")]
    [InlineData("data:text/html,hi")]
    [InlineData("gopher://example.com/")]
    [InlineData("https://user:pass@example.com/")]
    [InlineData("https://user@example.com/")]
    [InlineData("https://exa mple.com/")]
    [InlineData("https://example.com/\nX: y")]
    public void Unusable_urls_are_invalid(string? raw)
    {
        Assert.False(LinkUrl.TryNormalize(raw, anyPort: false, out _, out var error));
        Assert.Equal("link.invalid_url", error);
    }

    [Fact]
    public void Overlong_urls_are_invalid()
    {
        Assert.False(LinkUrl.TryNormalize("https://example.com/" + new string('a', LinkUrl.MaxLength), false, out _, out var error));
        Assert.Equal("link.invalid_url", error);
    }

    [Theory]
    [InlineData("https://example.com:8443/")]
    [InlineData("http://example.com:8080/")]
    [InlineData("http://example.com:443/")]
    [InlineData("https://example.com:80/")]
    [InlineData("http://127.0.0.1:5432/")]
    public void Other_ports_are_blocked_unless_any_port_is_allowed(string raw)
    {
        Assert.False(LinkUrl.TryNormalize(raw, anyPort: false, out _, out var error));
        Assert.Equal("link.blocked", error);
        Assert.True(LinkUrl.TryNormalize(raw, anyPort: true, out var uri, out _));
        Assert.Contains($":{new Uri(raw).Port}/", LinkUrl.Key(uri));
    }
}
