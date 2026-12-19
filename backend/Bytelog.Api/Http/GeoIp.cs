using System.Net;
using MaxMind.GeoIP2;

namespace Bytelog.Api.Http;

/// <summary>Where an address is, from a local MMDB database (DB-IP Lite or GeoLite2): no lookup leaves the server.</summary>
public sealed record GeoDto(
    string? CountryCode, string? Country, string? Region, string? City, double? Latitude, double? Longitude,
    string? TimeZone, long? Asn, string? Organization, bool Private = false);

public sealed class GeoIpOptions
{
    public const string Section = "GeoIP";
    public string CityPath { get; set; } = "storage/geoip/dbip-city-lite.mmdb";
    public string AsnPath { get; set; } = "storage/geoip/dbip-asn-lite.mmdb";
}

/// <summary>
/// Reads the city and ASN databases if present (scripts/fetch-geoip.sh downloads DB-IP Lite, CC BY 4.0).
/// Without them every lookup returns null.
/// </summary>
public sealed class GeoIp : IDisposable
{
    private readonly DatabaseReader? _city;
    private readonly DatabaseReader? _asn;

    public GeoIp(Microsoft.Extensions.Options.IOptions<GeoIpOptions> options, IHostEnvironment env, ILogger<GeoIp> log)
    {
        _city = Open(Path.Combine(env.ContentRootPath, options.Value.CityPath), log);
        _asn = Open(Path.Combine(env.ContentRootPath, options.Value.AsnPath), log);
    }

    public bool Available => _city is not null;

    private static DatabaseReader? Open(string path, ILogger log)
    {
        if (!File.Exists(path)) { log.LogWarning("GeoIP database not found at {Path}", path); return null; }
        return new DatabaseReader(path);
    }

    public GeoDto? Lookup(string? ip)
    {
        if (ip is null || !IPAddress.TryParse(ip, out var address)) return null;
        if (IsPrivate(address)) return new GeoDto(null, null, null, null, null, null, null, null, null, Private: true);
        string? cc = null, country = null, region = null, city = null, tz = null, org = null;
        double? lat = null, lon = null;
        long? asn = null;
        if (_city is not null && _city.TryCity(address, out var c) && c is not null)
        {
            cc = c.Country.IsoCode;
            country = c.Country.Name;
            region = c.MostSpecificSubdivision.Name;
            city = c.City.Name;
            lat = c.Location.Latitude;
            lon = c.Location.Longitude;
            tz = c.Location.TimeZone;
        }
        if (_asn is not null && _asn.TryAsn(address, out var a) && a is not null)
        {
            asn = a.AutonomousSystemNumber;
            org = a.AutonomousSystemOrganization;
        }
        return cc is null && asn is null ? null : new GeoDto(cc, country, region, city, lat, lon, tz, asn, org);
    }

    private static bool IsPrivate(IPAddress a)
    {
        if (IPAddress.IsLoopback(a)) return true;
        if (a.IsIPv4MappedToIPv6) a = a.MapToIPv4();
        if (a.AddressFamily == System.Net.Sockets.AddressFamily.InterNetworkV6)
            return a.IsIPv6LinkLocal || a.IsIPv6SiteLocal || a.IsIPv6UniqueLocal;
        var b = a.GetAddressBytes();
        return b[0] == 10 || (b[0] == 172 && b[1] is >= 16 and <= 31) || (b[0] == 192 && b[1] == 168)
               || (b[0] == 169 && b[1] == 254) || (b[0] == 100 && b[1] is >= 64 and <= 127);
    }

    public void Dispose()
    {
        _city?.Dispose();
        _asn?.Dispose();
    }
}
