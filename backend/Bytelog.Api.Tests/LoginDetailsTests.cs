using System.Text.Json;
using Bytelog.Api.Auth;
using Bytelog.Api.Http;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.Tests;

public class LoginDetailsTests
{
    private static JsonElement Json(string s) => JsonDocument.Parse(s).RootElement;

    [Fact]
    public void Fingerprint_hash_ignores_key_order()
    {
        var a = Fingerprint.Sanitize(Json("""{"screen":{"w":1440,"h":900},"tz":"Asia/Seoul","langs":["ko","en"]}"""))!;
        var b = Fingerprint.Sanitize(Json("""{"langs":["ko","en"],"tz":"Asia/Seoul","screen":{"h":900,"w":1440}}"""))!;
        Assert.Equal(Fingerprint.Hash(a), Fingerprint.Hash(b));
        var c = Fingerprint.Sanitize(Json("""{"langs":["en","ko"],"tz":"Asia/Seoul","screen":{"h":900,"w":1440}}"""))!;
        Assert.NotEqual(Fingerprint.Hash(a), Fingerprint.Hash(c));
    }

    [Fact]
    public void Fingerprint_rejects_what_is_not_a_small_object()
    {
        Assert.Null(Fingerprint.Sanitize(null));
        Assert.Null(Fingerprint.Sanitize(Json("[1,2]")));
        Assert.Null(Fingerprint.Sanitize(Json($$"""{"x":"{{new string('a', Fingerprint.MaxBytes)}}"}""")));
        Assert.Null(Fingerprint.Sanitize(Json("""{"a":{"b":{"c":{"d":{"e":{"f":{"g":1}}}}}}}""")));
    }

    private sealed class Env : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = "Test";
        public string ApplicationName { get; set; } = "Test";
        public string ContentRootPath { get; set; } = Path.GetTempPath();
        public Microsoft.Extensions.FileProviders.IFileProvider ContentRootFileProvider { get; set; } = null!;
    }

    [Theory]
    [InlineData("127.0.0.1")]
    [InlineData("10.1.2.3")]
    [InlineData("172.20.0.1")]
    [InlineData("192.168.0.10")]
    [InlineData("::1")]
    [InlineData("fd00::1")]
    public void Private_addresses_are_marked_without_a_database(string ip)
    {
        using var geo = new GeoIp(Options.Create(new GeoIpOptions { CityPath = "nope.mmdb", AsnPath = "nope.mmdb" }), new Env(), NullLogger<GeoIp>.Instance);
        Assert.True(geo.Lookup(ip)?.Private);
        Assert.Null(geo.Lookup("8.8.8.8"));
        Assert.Null(geo.Lookup("not an ip"));
    }
}
