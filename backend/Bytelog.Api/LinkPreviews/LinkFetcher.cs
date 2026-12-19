using System.Net;
using System.Net.Http.Headers;
using System.Net.Sockets;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.LinkPreviews;

public sealed class LinkPreviewOptions
{
    public const string Section = "LinkPreviews";

    /// <summary>
    /// Development only (ignored elsewhere): lets previews read loopback and private-network hosts
    /// on any port, for local stand-in servers in tests. Link-local, metadata and reserved
    /// addresses stay refused. Never turn this on in appsettings.
    /// </summary>
    public bool AllowPrivateHosts { get; set; }

    /// <summary>Where YouTube serves video thumbnails ({base}/vi/{id}/hqdefault.jpg). Tests point it at a stand-in.</summary>
    public string YouTubeThumbs { get; set; } = "https://i.ytimg.com";

    /// <summary>Vimeo's oEmbed endpoint, which names a video's thumbnail.</summary>
    public string VimeoOEmbed { get; set; } = "https://vimeo.com/api/oembed.json";
}

/// <summary>A link preview that can't be made; Code is an API error code such as link.blocked.</summary>
public sealed class LinkPreviewException(string code) : Exception(code)
{
    public string Code { get; } = code;
}

public sealed record FetchedPage(Uri FinalUrl, byte[] Html, string? Charset, bool HeadComplete);

/// <summary>
/// Any response, errors included. Body holds at most the limit asked for; Truncated says there was more.
/// </summary>
public sealed record FetchedResponse(
    int Status, Uri FinalUrl, string? MediaType, string? Charset, byte[] Body, bool Truncated,
    System.Net.Http.Headers.HttpResponseHeaders Headers)
{
    public bool IsSuccess => Status is >= 200 and <= 299;

    public string? Header(string name) =>
        Headers.TryGetValues(name, out var values) ? values.FirstOrDefault() : null;
}

/// <summary>
/// Reads pages and images from the web for link previews, guarded against SSRF: every connection
/// resolves the host itself, refuses unless all its addresses are public (see
/// <see cref="LinkAddress"/>), and connects to exactly the address it checked, so DNS rebinding
/// can't swap it. The request keeps the host name (Host header and TLS SNI). Redirects are
/// followed by hand, each one checked again. No cookies, credentials, proxies or referrers.
/// </summary>
public sealed class LinkFetcher : IDisposable
{
    public const int MaxRedirects = 3;
    public const int MaxHtmlBytes = 1024 * 1024;
    public const int MaxImageBytes = 10 * 1024 * 1024;
    public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(8);
    private const string UserAgent = "Mozilla/5.0 (compatible; LinkPreview/1.0)";

    private readonly HttpClient http;
    private readonly ILogger<LinkFetcher> logger;

    public LinkFetcher(IOptions<LinkPreviewOptions> options, IHostEnvironment env, ILogger<LinkFetcher> logger)
    {
        this.logger = logger;
        AllowPrivate = options.Value.AllowPrivateHosts && env.IsDevelopment();
        var allowPrivate = AllowPrivate;
        var handler = new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            UseProxy = false,
            Credentials = null,
            PreAuthenticate = false,
            AutomaticDecompression = DecompressionMethods.All,
            ConnectTimeout = TimeSpan.FromSeconds(5),
            PooledConnectionLifetime = TimeSpan.FromMinutes(1),
            PooledConnectionIdleTimeout = TimeSpan.FromSeconds(30),
            MaxResponseHeadersLength = 64, // KiB
            ConnectCallback = (ctx, ct) => ConnectAsync(ctx.DnsEndPoint, allowPrivate, ct),
        };
        http = new HttpClient(handler) { Timeout = System.Threading.Timeout.InfiniteTimeSpan };
    }

    /// <summary>The Development allowlist for loopback and private hosts is on.</summary>
    public bool AllowPrivate { get; }

    /// <summary>localhost and names under it: this machine by definition, nothing to find out.</summary>
    private static bool IsLocalName(string host)
    {
        var h = host.TrimEnd('.');
        return h.Equals("localhost", StringComparison.OrdinalIgnoreCase) || h.EndsWith(".localhost", StringComparison.OrdinalIgnoreCase);
    }

    private static async ValueTask<Stream> ConnectAsync(DnsEndPoint endPoint, bool allowPrivate, CancellationToken ct)
    {
        var host = endPoint.Host.Trim('[', ']');
        IPAddress[] addresses;
        if (IPAddress.TryParse(host, out var literal)) addresses = [literal];
        else
        {
            try { addresses = await Dns.GetHostAddressesAsync(host, ct); }
            catch (SocketException) { throw new LinkPreviewException("link.fetch_failed"); }
        }
        if (addresses.Length == 0) throw new LinkPreviewException("link.fetch_failed");
        // All of them: a host that also points somewhere internal is refused outright.
        // An address written out is refused as such. A name that resolves to one is answered like a
        // name that resolves to nothing: saying which would let a member map the internal network's names.
        if (addresses.Any(a => !LinkAddress.IsAllowed(a, allowPrivate)))
            throw new LinkPreviewException(literal is not null || IsLocalName(host) ? "link.blocked" : "link.fetch_failed");

        Exception? last = null;
        foreach (var address in addresses)
        {
            var target = address.IsIPv4MappedToIPv6 ? address.MapToIPv4() : address;
            var socket = new Socket(target.AddressFamily, SocketType.Stream, ProtocolType.Tcp) { NoDelay = true };
            try
            {
                await socket.ConnectAsync(new IPEndPoint(target, endPoint.Port), ct);
                return new NetworkStream(socket, ownsSocket: true);
            }
            catch (SocketException ex)
            {
                socket.Dispose();
                last = ex;
            }
            catch
            {
                socket.Dispose();
                throw;
            }
        }
        throw new HttpRequestException("connect failed", last);
    }

    /// <summary>Reads a page's head: at most <see cref="MaxHtmlBytes"/>, stopping after &lt;/head&gt;.</summary>
    public async Task<FetchedPage> GetPageAsync(Uri url, CancellationToken ct)
    {
        var (response, finalUrl) = await SendAsync(url, "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", ct);
        using var owned = response;
        var type = response.Content.Headers.ContentType?.MediaType?.ToLowerInvariant();
        if (type is not ("text/html" or "application/xhtml+xml")) throw new LinkPreviewException("link.not_html");

        await using var stream = await response.Content.ReadAsStreamAsync(ct);
        var buffer = new byte[MaxHtmlBytes];
        var length = 0;
        var headComplete = false;
        while (length < buffer.Length)
        {
            var n = await stream.ReadAsync(buffer.AsMemory(length), ct);
            if (n == 0) { headComplete = true; break; } // the whole page
            var searchFrom = Math.Max(0, length - 8);
            length += n;
            var end = OgParser.FindHeadEnd(buffer.AsSpan(searchFrom, length - searchFrom));
            if (end >= 0)
            {
                length = searchFrom + end;
                headComplete = true;
                break;
            }
        }
        return new FetchedPage(finalUrl, buffer[..length],
            response.Content.Headers.ContentType?.CharSet, headComplete);
    }

    /// <summary>Downloads an image of at most <see cref="MaxImageBytes"/>; null when it isn't one or is larger.</summary>
    public async Task<byte[]?> GetImageAsync(Uri url, CancellationToken ct)
    {
        var (response, _) = await SendAsync(url, "image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8", ct);
        using var owned = response;
        var type = response.Content.Headers.ContentType?.MediaType?.ToLowerInvariant();
        if (type is null || !type.StartsWith("image/", StringComparison.Ordinal)) return null;
        if (response.Content.Headers.ContentLength > MaxImageBytes) return null;

        await using var stream = await response.Content.ReadAsStreamAsync(ct);
        using var copy = new MemoryStream();
        var chunk = new byte[81920];
        int n;
        while ((n = await stream.ReadAsync(chunk, ct)) > 0)
        {
            if (copy.Length + n > MaxImageBytes) return null;
            copy.Write(chunk, 0, n);
        }
        return copy.ToArray();
    }

    /// <summary>
    /// A GET of any http(s) URL under the same guards (addresses, redirects, no cookies), returning
    /// error statuses too, with at most <paramref name="maxBytes"/> of the body.
    /// </summary>
    public async Task<FetchedResponse> FetchAsync(Uri url, string accept, int maxBytes, CancellationToken ct)
    {
        if (!LinkUrl.TryNormalize(url, AllowPrivate, out _, out var error)) throw new LinkPreviewException(error);
        var (response, finalUrl) = await SendAsync(url, accept, ct, allowErrors: true);
        using var owned = response;
        await using var stream = await response.Content.ReadAsStreamAsync(ct);
        var buffer = new byte[Math.Min(maxBytes + 1, 64 * 1024)];
        using var body = new MemoryStream();
        var truncated = false;
        int n;
        while ((n = await stream.ReadAsync(buffer, ct)) > 0)
        {
            if (body.Length + n > maxBytes)
            {
                body.Write(buffer, 0, (int)(maxBytes - body.Length));
                truncated = true;
                break;
            }
            body.Write(buffer, 0, n);
        }
        var type = response.Content.Headers.ContentType;
        return new FetchedResponse((int)response.StatusCode, finalUrl, type?.MediaType?.ToLowerInvariant(), type?.CharSet,
            body.ToArray(), truncated, response.Headers);
    }

    /// <summary>
    /// GET with redirects followed by hand (each target checked again): the final response and its
    /// URL. Unless <paramref name="allowErrors"/>, anything but 2xx is an exception.
    /// </summary>
    private async Task<(HttpResponseMessage Response, Uri Url)> SendAsync(Uri url, string accept, CancellationToken ct,
        bool allowErrors = false)
    {
        var current = url;
        for (var hop = 0; ; hop++)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, current);
            request.Headers.UserAgent.ParseAdd(UserAgent);
            request.Headers.Accept.ParseAdd(accept);
            request.Headers.AcceptLanguage.ParseAdd("*");

            HttpResponseMessage response;
            try
            {
                response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
            }
            catch (HttpRequestException ex) when (Unwrap(ex) is null && ex.HttpRequestError is HttpRequestError.ResponseEnded
                                                      or HttpRequestError.ConnectionError)
            {
                // A connection the server dropped as it was reused, or a hiccup: a GET may be tried once more.
                logger.LogInformation("Retrying {Host} after {Error}", current.Host, ex.HttpRequestError);
                using var retry = new HttpRequestMessage(HttpMethod.Get, current);
                retry.Headers.UserAgent.ParseAdd(UserAgent);
                retry.Headers.Accept.ParseAdd(accept);
                retry.Headers.AcceptLanguage.ParseAdd("*");
                try { response = await http.SendAsync(retry, HttpCompletionOption.ResponseHeadersRead, ct); }
                catch (HttpRequestException again)
                {
                    logger.LogInformation("Couldn't read {Host}: {Error}", current.Host, again.HttpRequestError);
                    throw Unwrap(again) ?? new LinkPreviewException("link.fetch_failed");
                }
            }
            catch (HttpRequestException ex)
            {
                if (Unwrap(ex) is { } refused) throw refused;
                logger.LogInformation("Couldn't read {Host}: {Error}", current.Host, ex.HttpRequestError);
                throw new LinkPreviewException("link.fetch_failed");
            }

            var status = (int)response.StatusCode;
            if (status is 301 or 302 or 303 or 307 or 308)
            {
                var location = response.Headers.Location;
                response.Dispose();
                if (location is null) throw new LinkPreviewException("link.fetch_failed");
                if (hop >= MaxRedirects) throw new LinkPreviewException("link.too_many_redirects");
                var next = location.IsAbsoluteUri ? location : new Uri(current, location);
                if (!LinkUrl.TryNormalize(next, AllowPrivate, out var normal, out _)) throw new LinkPreviewException("link.blocked");
                current = normal;
                continue;
            }
            if (status is < 200 or > 299 && !allowErrors)
            {
                response.Dispose();
                throw new LinkPreviewException("link.fetch_failed");
            }
            return (response, current);
        }
    }

    private static LinkPreviewException? Unwrap(Exception? ex)
    {
        for (; ex is not null; ex = ex.InnerException)
            if (ex is LinkPreviewException lp) return lp;
        return null;
    }

    public void Dispose() => http.Dispose();
}
