using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Bytelog.Api.LinkPreviews;
using Bytelog.Api.Security;
using Bytelog.Api.YouTube;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.Tests;

public class YouTubeTests
{
    [Theory]
    [InlineData("PT45S", 45)]
    [InlineData("PT3M33S", 213)]
    [InlineData("PT1H2M3S", 3723)]
    [InlineData("PT2H", 7200)]
    [InlineData("P1DT2H3M4S", 93784)]
    [InlineData("P1W", 604800)]
    [InlineData("PT1.5S", 1)]
    [InlineData("P0D", null)]     // a live stream
    [InlineData("PT0S", null)]
    [InlineData("", null)]
    [InlineData("3:33", null)]
    [InlineData("PT1H2M3SX", null)]
    [InlineData(null, null)]
    public void Durations_are_read_in_seconds(string? iso, int? seconds) => Assert.Equal(seconds, YouTubeSearchService.ParseDuration(iso));

    [Theory]
    [InlineData(403, """{"error":{"code":403,"errors":[{"reason":"quotaExceeded"}]}}""", "youtube.quota")]
    [InlineData(403, """{"error":{"code":403,"errors":[{"reason":"dailyLimitExceeded"}]}}""", "youtube.quota")]
    [InlineData(429, "", "youtube.quota")]
    [InlineData(400, """{"error":{"code":400,"errors":[{"reason":"badRequest"}],"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}""", "youtube.key_invalid")]
    [InlineData(400, """{"error":{"code":400,"errors":[{"reason":"keyInvalid"}]}}""", "youtube.key_invalid")]
    [InlineData(403, """{"error":{"code":403,"errors":[{"reason":"accessNotConfigured"}]}}""", "youtube.key_invalid")]
    [InlineData(403, """{"error":{"code":403,"errors":[{"reason":"forbidden"}]}}""", "youtube.key_invalid")]
    [InlineData(500, "oops", "youtube.fetch")]
    [InlineData(400, """{"error":{"code":400,"errors":[{"reason":"invalidSearchFilter"}]}}""", "youtube.fetch")]
    public void Errors_map_to_codes(int status, string body, string code) =>
        Assert.Equal(code, YouTubeSearchService.ErrorCode(status, Encoding.UTF8.GetBytes(body)));

    private const string SearchJson = """
        { "nextPageToken": "CAwQAA",
          "items": [
            { "id": { "kind": "youtube#video", "videoId": "dQw4w9WgXcQ" },
              "snippet": { "title": "Rick &amp; Roll", "channelTitle": "Rick", "publishedAt": "2009-10-25T06:57:33Z" } },
            { "id": { "kind": "youtube#channel", "channelId": "UC123" }, "snippet": { "title": "a channel" } },
            { "id": { "videoId": "../../etc/x" }, "snippet": { "title": "bad id" } },
            { "id": { "videoId": "a-b_c-d_e-f" }, "snippet": { "title": "Second", "channelTitle": "Ch" } }
          ] }
        """;
    private const string VideosJson = """
        { "items": [
            { "id": "dQw4w9WgXcQ", "contentDetails": { "duration": "PT3M33S" }, "statistics": { "viewCount": "1600000000" } },
            { "id": "a-b_c-d_e-f", "contentDetails": { "duration": "P0D" }, "statistics": {} } ] }
        """;

    [Fact]
    public void Search_results_are_mapped()
    {
        var (items, next) = YouTubeSearchService.ParseSearch(JsonDocument.Parse(SearchJson));
        Assert.Equal("CAwQAA", next);
        Assert.Equal(["dQw4w9WgXcQ", "a-b_c-d_e-f"], items.Select(i => i.Id));
        Assert.Equal("Rick & Roll", items[0].Title);
        Assert.Equal("Rick", items[0].Channel);
        Assert.Equal(new DateTimeOffset(2009, 10, 25, 6, 57, 33, TimeSpan.Zero), items[0].PublishedAt);
        var details = YouTubeSearchService.ParseVideos(JsonDocument.Parse(VideosJson));
        Assert.Equal((213, 1_600_000_000L), (details["dQw4w9WgXcQ"].Duration, details["dQw4w9WgXcQ"].Views));
        Assert.Equal((null, null), (details["a-b_c-d_e-f"].Duration, details["a-b_c-d_e-f"].Views));
    }

    [Theory]
    [InlineData("ko", "KR", "ko")]
    [InlineData("en", "US", "en")]
    [InlineData("ja", "JP", "ja")]
    public void Region_follows_the_language(string locale, string region, string language) =>
        Assert.Equal((region, language), YouTubeSearchService.RegionOf(locale));

    [Theory]
    [InlineData("  cats  ", "cats")]
    [InlineData("", null)]
    [InlineData("   ", null)]
    [InlineData("a\u0000b", null)]
    public void Queries_are_checked(string q, string? normal) => Assert.Equal(normal, YouTubeSearchService.NormalizeQuery(q));

    private sealed class Handler(Func<HttpRequestMessage, HttpResponseMessage> answer) : HttpMessageHandler
    {
        public List<HttpRequestMessage> Requests { get; } = [];
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Requests.Add(request);
            return Task.FromResult(answer(request));
        }
    }

    private sealed class Factory(HttpMessageHandler handler) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(handler, disposeHandler: false);
    }

    private sealed class Thumbs : IYouTubeThumbs
    {
        public Task<LinkImageDto?> GetAsync(string videoId, CancellationToken ct) =>
            Task.FromResult<LinkImageDto?>(videoId == "dQw4w9WgXcQ" ? new LinkImageDto(Guid.Empty, 480, 360) : null);
    }

    private static (YouTubeSearchService, Handler) Service(Func<HttpRequestMessage, HttpResponseMessage> answer)
    {
        var handler = new Handler(answer);
        return (new YouTubeSearchService(new Factory(handler), new MemoryCache(new MemoryCacheOptions()),
            Options.Create(new YouTubeOptions { ApiBase = "http://stand-in/youtube/v3" }), new Thumbs()), handler);
    }

    private static HttpResponseMessage Json(string body, HttpStatusCode status = HttpStatusCode.OK) =>
        new(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

    [Fact]
    public async Task Searches_combine_both_calls_and_are_cached()
    {
        var (service, handler) = Service(r => Json(r.RequestUri!.AbsolutePath.EndsWith("/search") ? SearchJson : VideosJson));
        var first = await service.SearchAsync("secret-key", "rick", null, "ja", default);
        Assert.Equal(2, first.Items.Count);
        Assert.Equal(213, first.Items[0].Duration);
        Assert.Equal(1_600_000_000L, first.Items[0].Views);
        Assert.Equal(480, first.Items[0].Thumb?.Width);
        Assert.Null(first.Items[1].Thumb);
        Assert.Equal("CAwQAA", first.NextPageToken);

        var search = handler.Requests[0].RequestUri!;
        Assert.Equal("/youtube/v3/search", search.AbsolutePath);
        foreach (var part in new[] { "part=snippet", "type=video", "maxResults=12", "safeSearch=moderate", "regionCode=JP", "relevanceLanguage=ja", "q=rick" })
            Assert.Contains(part, search.Query);
        Assert.Contains("id=dQw4w9WgXcQ%2Ca-b_c-d_e-f", handler.Requests[1].RequestUri!.Query);
        // The key travels in a header, never in the address.
        Assert.All(handler.Requests, r =>
        {
            Assert.Equal("secret-key", r.Headers.GetValues("x-goog-api-key").Single());
            Assert.DoesNotContain("secret-key", r.RequestUri!.ToString());
        });

        var again = await service.SearchAsync("secret-key", "rick", null, "ja", default);
        Assert.Same(first, again);
        Assert.Equal(2, handler.Requests.Count);
        await service.SearchAsync("secret-key", "rick", null, "ko", default);   // another language: another search
        await service.SearchAsync("secret-key", "rick", "CAwQAA", "ja", default);   // the next page
        Assert.Equal(6, handler.Requests.Count);
    }

    [Fact]
    public async Task Refusals_become_codes_and_are_not_cached()
    {
        var calls = 0;
        var (service, _) = Service(_ => { calls++; return Json("""{"error":{"errors":[{"reason":"quotaExceeded"}]}}""", HttpStatusCode.Forbidden); });
        var e = await Assert.ThrowsAsync<YouTubeException>(() => service.SearchAsync("k", "x", null, "ko", default));
        Assert.Equal("youtube.quota", e.Code);
        await Assert.ThrowsAsync<YouTubeException>(() => service.SearchAsync("k", "x", null, "ko", default));
        Assert.Equal(2, calls);
    }

    [Fact]
    public async Task An_empty_search_skips_the_second_call()
    {
        var (service, handler) = Service(_ => Json("""{"items":[]}"""));
        var result = await service.SearchAsync("k", "nothing", null, "ko", default);
        Assert.Empty(result.Items);
        Assert.Null(result.NextPageToken);
        Assert.Single(handler.Requests);
    }

    [Fact]
    public void The_key_is_sealed_and_never_shown()
    {
        var store = new YouTubeSettingsStore(null!, new SecretBox(RandomNumberGenerator.GetBytes(32)));
        var sealedKey = store.SealForTest("AIzaSy-test-key");
        Assert.DoesNotContain("AIzaSy", sealedKey);
        Assert.DoesNotContain("AIzaSy", Encoding.UTF8.GetString(Convert.FromBase64String(sealedKey)));
        Assert.Equal("AIzaSy-test-key", store.Open(sealedKey));
        // Sealed under another secret key: as good as not set.
        Assert.Null(new YouTubeSettingsStore(null!, new SecretBox(RandomNumberGenerator.GetBytes(32))).Open(sealedKey));
        Assert.Equal(sealedKey, YouTubeSettingsStore.SealedOf(JsonSerializer.Serialize(new { apiKeySealed = sealedKey })));
        // What the admin page gets has no key in it, only whether one is set.
        Assert.Equal(["ApiKeySet"], typeof(YouTubeSettingsDto).GetProperties().Select(p => p.Name));
    }

    [Theory]
    [InlineData("AIzaSyA-abc_123", true)]
    [InlineData("", false)]
    [InlineData("has space", false)]
    [InlineData("tab\tkey", false)]
    public void Keys_are_checked(string key, bool ok) => Assert.Equal(ok, YouTubeSettingsStore.IsKey(key));
}
