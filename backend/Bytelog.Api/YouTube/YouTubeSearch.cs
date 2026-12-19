using System.Globalization;
using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using Bytelog.Api.LinkPreviews;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.YouTube;

/// <summary>A search result: what the editor's picker shows. <see cref="Duration"/> is in seconds.</summary>
public sealed record YouTubeVideoDto(
    string Id, string Title, string Channel, DateTimeOffset? PublishedAt, int? Duration, long? Views, LinkImageDto? Thumb);

public sealed record YouTubeSearchDto(IReadOnlyList<YouTubeVideoDto> Items, string? NextPageToken);

/// <summary>A search the YouTube API refused or couldn't answer; <see cref="Code"/> is youtube.*.</summary>
public sealed class YouTubeException(string code) : Exception(code)
{
    public string Code { get; } = code;
}

/// <summary>A video's thumbnail, kept on this site (the link-preview image pipeline).</summary>
public interface IYouTubeThumbs
{
    Task<LinkImageDto?> GetAsync(string videoId, CancellationToken ct);
}

/// <summary>Thumbnails through <see cref="VideoPosterService"/>: read once by the server, re-encoded, cached per video.</summary>
public sealed class PosterThumbs(VideoPosterService posters) : IYouTubeThumbs
{
    public async Task<LinkImageDto?> GetAsync(string videoId, CancellationToken ct)
    {
        try { return await posters.GetAsync("youtube", videoId, false, ct); }
        catch (LinkPreviewException) { return null; }
    }
}

/// <summary>
/// Video search for the editor: YouTube Data API v3 search.list (12 videos, safe search, the
/// reader's region and language), then videos.list for durations and view counts. Identical
/// searches are answered from memory for 10 minutes (the API's daily quota is small). The key goes
/// in a header, never in a URL; nothing of the API's answers is logged.
/// </summary>
public sealed partial class YouTubeSearchService(
    IHttpClientFactory http, IMemoryCache cache, IOptions<YouTubeOptions> options, IYouTubeThumbs thumbs)
{
    public const string ClientName = "youtube";
    public const int PageSize = 12;
    public const int MaxQueryLength = 200;
    public const int MaxPageTokenLength = 200;
    public static readonly TimeSpan CacheFor = TimeSpan.FromMinutes(10);
    private static readonly TimeSpan CallTimeout = TimeSpan.FromSeconds(15);
    private const int MaxBody = 512 * 1024;

    public static void Configure(IServiceCollection services) =>
        services.AddHttpClient(ClientName, c => c.Timeout = Timeout.InfiniteTimeSpan)
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
            {
                ConnectTimeout = TimeSpan.FromSeconds(10),
                PooledConnectionLifetime = TimeSpan.FromMinutes(5),
                // A redirect would carry the key header wherever it points.
                AllowAutoRedirect = false,
                AutomaticDecompression = DecompressionMethods.All,
            });

    /// <summary>Region and relevance language for the page's language.</summary>
    public static (string Region, string Language) RegionOf(string locale) => locale switch
    {
        "en" => ("US", "en"),
        "ja" => ("JP", "ja"),
        _ => ("KR", "ko"),
    };

    /// <summary>The query, trimmed; null when empty or too long.</summary>
    public static string? NormalizeQuery(string? q)
    {
        var s = q?.Trim();
        return s is { Length: > 0 and <= MaxQueryLength } && !s.Any(char.IsControl) ? s : null;
    }

    public static bool IsPageToken(string? token) =>
        token is null || (token.Length is > 0 and <= MaxPageTokenLength && PageTokenPattern().IsMatch(token));

    /// <summary>A search: from the cache when the same one ran in the last 10 minutes.</summary>
    /// <exception cref="YouTubeException">youtube.quota, youtube.key_invalid, youtube.fetch.</exception>
    public async Task<YouTubeSearchDto> SearchAsync(string apiKey, string query, string? pageToken, string locale, CancellationToken ct)
    {
        var (region, language) = RegionOf(locale);
        var cacheKey = $"youtube:search:{language}:{pageToken}:{query}";
        if (cache.TryGetValue(cacheKey, out YouTubeSearchDto? hit) && hit is not null) return hit;

        var search = await GetAsync(apiKey, "search", new()
        {
            ["part"] = "snippet", ["type"] = "video", ["maxResults"] = PageSize.ToString(CultureInfo.InvariantCulture),
            ["safeSearch"] = "moderate", ["regionCode"] = region, ["relevanceLanguage"] = language, ["q"] = query,
            ["pageToken"] = pageToken,
        }, ct);
        var (found, next) = ParseSearch(search);
        Dictionary<string, (int? Duration, long? Views)> details = [];
        if (found.Count > 0)
            details = ParseVideos(await GetAsync(apiKey, "videos", new()
            {
                ["part"] = "contentDetails,statistics", ["id"] = string.Join(',', found.Select(f => f.Id)),
                ["maxResults"] = PageSize.ToString(CultureInfo.InvariantCulture),
            }, ct));

        var images = await Task.WhenAll(found.Select(f => thumbs.GetAsync(f.Id, ct)));
        var items = found.Select((f, i) =>
        {
            details.TryGetValue(f.Id, out var d);
            return new YouTubeVideoDto(f.Id, f.Title, f.Channel, f.PublishedAt, d.Duration, d.Views, images[i]);
        }).ToList();
        var result = new YouTubeSearchDto(items, next);
        cache.Set(cacheKey, result, CacheFor);
        return result;
    }

    /// <summary>Checks a key with one cheap call (videos.list for a known id: 1 quota unit).</summary>
    public async Task TestAsync(string apiKey, CancellationToken ct) =>
        await GetAsync(apiKey, "videos", new() { ["part"] = "id", ["id"] = "dQw4w9WgXcQ" }, ct);

    private async Task<JsonDocument> GetAsync(string apiKey, string resource, Dictionary<string, string?> query, CancellationToken ct)
    {
        var qs = string.Join('&', query.Where(kv => kv.Value is not null)
            .Select(kv => $"{Uri.EscapeDataString(kv.Key)}={Uri.EscapeDataString(kv.Value!)}"));
        using var request = new HttpRequestMessage(HttpMethod.Get, $"{options.Value.ApiBase.TrimEnd('/')}/{resource}?{qs}");
        request.Headers.Add("x-goog-api-key", apiKey);
        request.Headers.Accept.ParseAdd("application/json");
        using var budget = CancellationTokenSource.CreateLinkedTokenSource(ct);
        budget.CancelAfter(CallTimeout);
        try
        {
            using var response = await http.CreateClient(ClientName).SendAsync(request, HttpCompletionOption.ResponseHeadersRead, budget.Token);
            var body = await ReadAsync(response, budget.Token);
            if (!response.IsSuccessStatusCode) throw new YouTubeException(ErrorCode((int)response.StatusCode, body));
            return JsonDocument.Parse(body);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new YouTubeException("youtube.fetch");
        }
        catch (Exception e) when (e is HttpRequestException or IOException or JsonException)
        {
            throw new YouTubeException("youtube.fetch");
        }
    }

    private static async Task<byte[]> ReadAsync(HttpResponseMessage response, CancellationToken ct)
    {
        await using var stream = await response.Content.ReadAsStreamAsync(ct);
        using var buffer = new MemoryStream();
        var chunk = new byte[16 * 1024];
        int n;
        while ((n = await stream.ReadAsync(chunk, ct)) > 0)
        {
            if (buffer.Length + n > MaxBody) throw new IOException("too large");
            buffer.Write(chunk, 0, n);
        }
        return buffer.ToArray();
    }

    /// <summary>
    /// The API's refusal as a code: quota spent (or rate-limited), the key refused (invalid,
    /// restricted, the API not enabled for it), or anything else.
    /// </summary>
    public static string ErrorCode(int status, ReadOnlySpan<byte> body)
    {
        var reasons = new List<string>();
        try
        {
            var reader = new Utf8JsonReader(body);
            using var doc = JsonDocument.ParseValue(ref reader);
            if (doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("error", out var error)
                && error.ValueKind == JsonValueKind.Object)
            {
                foreach (var name in new[] { "errors", "details" })
                    if (error.TryGetProperty(name, out var list) && list.ValueKind == JsonValueKind.Array)
                        foreach (var item in list.EnumerateArray())
                            if (item.ValueKind == JsonValueKind.Object && item.TryGetProperty("reason", out var r) && r.ValueKind == JsonValueKind.String)
                                reasons.Add(r.GetString()!);
                if (error.TryGetProperty("status", out var st) && st.ValueKind == JsonValueKind.String) reasons.Add(st.GetString()!);
            }
        }
        catch (JsonException) { /* not JSON: by status alone */ }

        bool Has(params string[] values) => reasons.Any(r => values.Contains(r, StringComparer.OrdinalIgnoreCase));
        if (status == 429 || Has("quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded", "userRateLimitExceeded", "RESOURCE_EXHAUSTED"))
            return "youtube.quota";
        if (Has("keyInvalid", "API_KEY_INVALID", "keyExpired", "API_KEY_SERVICE_BLOCKED", "API_KEY_HTTP_REFERRER_BLOCKED",
                "API_KEY_IP_ADDRESS_BLOCKED", "accessNotConfigured", "SERVICE_DISABLED", "ipRefererBlocked", "forbidden")
            || status is 401 or 403)
            return "youtube.key_invalid";
        if (status == 400 && Has("INVALID_ARGUMENT") && reasons.Count == 1) return "youtube.key_invalid";
        return "youtube.fetch";
    }

    public sealed record Found(string Id, string Title, string Channel, DateTimeOffset? PublishedAt);

    /// <summary>search.list's videos (ids, titles, channels, dates) and the next page's token.</summary>
    public static (List<Found> Items, string? Next) ParseSearch(JsonDocument doc)
    {
        var root = doc.RootElement;
        var items = new List<Found>();
        if (root.TryGetProperty("items", out var list) && list.ValueKind == JsonValueKind.Array)
            foreach (var item in list.EnumerateArray())
            {
                if (!item.TryGetProperty("id", out var idObj) || idObj.ValueKind != JsonValueKind.Object
                    || !idObj.TryGetProperty("videoId", out var idEl) || idEl.GetString() is not { } id || !VideoPosterService.IsValid("youtube", id))
                    continue;
                if (items.Any(f => f.Id == id)) continue;
                var snippet = item.TryGetProperty("snippet", out var s) && s.ValueKind == JsonValueKind.Object ? s : default;
                var title = Text(snippet, "title", 300) ?? "";
                var channel = Text(snippet, "channelTitle", 200) ?? "";
                DateTimeOffset? published = Text(snippet, "publishedAt", 40) is { } p
                    && DateTimeOffset.TryParse(p, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var at) ? at : null;
                items.Add(new Found(id, WebUtility.HtmlDecode(title), WebUtility.HtmlDecode(channel), published));
            }
        var next = root.TryGetProperty("nextPageToken", out var n) && n.ValueKind == JsonValueKind.String && IsPageToken(n.GetString())
            ? n.GetString() : null;
        return (items, next);
    }

    /// <summary>videos.list's durations (seconds) and view counts by video id.</summary>
    public static Dictionary<string, (int? Duration, long? Views)> ParseVideos(JsonDocument doc)
    {
        var out_ = new Dictionary<string, (int?, long?)>();
        if (!doc.RootElement.TryGetProperty("items", out var list) || list.ValueKind != JsonValueKind.Array) return out_;
        foreach (var item in list.EnumerateArray())
        {
            if (!item.TryGetProperty("id", out var idEl) || idEl.ValueKind != JsonValueKind.String) continue;
            int? duration = item.TryGetProperty("contentDetails", out var cd) && cd.ValueKind == JsonValueKind.Object
                ? ParseDuration(Text(cd, "duration", 40)) : null;
            long? views = item.TryGetProperty("statistics", out var st) && st.ValueKind == JsonValueKind.Object
                && Text(st, "viewCount", 30) is { } v && long.TryParse(v, NumberStyles.None, CultureInfo.InvariantCulture, out var count) ? count : null;
            out_[idEl.GetString()!] = (duration, views);
        }
        return out_;
    }

    /// <summary>An ISO 8601 duration as YouTube gives it ("PT1H2M3S", "P1DT2H", "PT45S") in seconds; null for none or a live stream ("P0D").</summary>
    public static int? ParseDuration(string? iso)
    {
        if (iso is null) return null;
        var m = DurationPattern().Match(iso);
        if (!m.Success) return null;
        long Part(string name) => m.Groups[name].Success ? long.Parse(m.Groups[name].Value, CultureInfo.InvariantCulture) : 0;
        var seconds = Part("w") * 604800 + Part("d") * 86400 + Part("h") * 3600 + Part("m") * 60 + Part("s");
        return seconds is > 0 and <= int.MaxValue ? (int)seconds : null;
    }

    private static string? Text(JsonElement obj, string name, int max) =>
        obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String
            ? (v.GetString() is { } s && s.Length > max ? s[..max] : v.GetString()) : null;

    [GeneratedRegex(@"^P(?:(?<w>\d{1,4})W)?(?:(?<d>\d{1,5})D)?(?:T(?:(?<h>\d{1,6})H)?(?:(?<m>\d{1,7})M)?(?:(?<s>\d{1,9})(?:\.\d+)?S)?)?\z")]
    private static partial Regex DurationPattern();

    [GeneratedRegex(@"^[A-Za-z0-9_-]+\z")]
    private static partial Regex PageTokenPattern();
}
