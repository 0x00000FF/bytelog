using Bytelog.Api.Http;
using Microsoft.AspNetCore.Http;

namespace Bytelog.Api.Tests;

public class RequestMetaTests
{
    [Theory]
    [InlineData("192.168.10.20", "192.168.*.*")]
    [InlineData("::ffff:203.0.113.9", "203.0.*.*")]
    [InlineData("2001:db8:85a3::8a2e:370:7334", "2001:db8:*:*")]
    [InlineData(null, "*.*.*.*")]
    [InlineData("not an ip", "*.*.*.*")]
    public void Masks_addresses(string? ip, string expected) => Assert.Equal(expected, RequestMeta.Mask(ip));

    [Fact]
    public void Collects_request_headers()
    {
        var ctx = new DefaultHttpContext();
        ctx.Connection.RemoteIpAddress = System.Net.IPAddress.Parse("::ffff:198.51.100.7");
        ctx.Request.Headers.UserAgent = "Mozilla/5.0 Test";
        ctx.Request.Headers.AcceptLanguage = "ko-KR,ko;q=0.9";
        ctx.Request.Headers.Referer = "https://blog.example/e/AbCdEfGh1234";
        ctx.Request.Headers["Sec-CH-UA-Platform"] = "\"macOS\"";
        var m = RequestMeta.From(ctx);
        Assert.Equal("198.51.100.7", m.Ip);
        Assert.Equal("Mozilla/5.0 Test", m.UserAgent);
        Assert.Equal("ko-KR,ko;q=0.9", m.AcceptLanguage);
        Assert.Equal("https://blog.example/e/AbCdEfGh1234", m.Referer);
        Assert.Contains("sec-ch-ua-platform", m.ClientHintsJson);
    }

    [Fact]
    public void Caps_huge_headers()
    {
        var ctx = new DefaultHttpContext();
        ctx.Request.Headers.UserAgent = new string('a', 5000);
        Assert.Equal(1000, RequestMeta.From(ctx).UserAgent!.Length);
    }
}
