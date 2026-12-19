using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.LinkPreviews;

/// <summary>
/// Poster thumbnails of embedded YouTube and Vimeo videos, read by the server (through
/// <see cref="LinkFetcher"/>'s guards) and re-encoded like link-card thumbnails, so a reader's
/// browser contacts the video site only once they press play.
/// </summary>
public sealed partial class VideoPosterService(
    LinkFetcher fetcher, LinkPreviewRepository repo, IOptions<LinkPreviewOptions> options, TimeProvider time)
{
    public static readonly TimeSpan CacheFor = TimeSpan.FromDays(3);
    private const string ImageAccept = "image/webp,image/png,image/jpeg,image/*;q=0.8";

    public static bool IsValid(string? provider, string? id) => provider switch
    {
        "youtube" => id is not null && YouTubeId().IsMatch(id),
        "vimeo" => id is not null && VimeoId().IsMatch(id),
        _ => false,
    };

    /// <exception cref="LinkPreviewException">video.not_found, link.* codes.</exception>
    public async Task<LinkImageDto> GetAsync(string provider, string id, bool refresh, CancellationToken ct)
    {
        if (!refresh && await repo.GetVideoPosterAsync(provider, id) is { } cached
            && cached.FetchedAt > time.GetUtcNow().UtcDateTime - CacheFor)
            return new LinkImageDto(cached.Id, cached.Width, cached.Height);

        using var budget = CancellationTokenSource.CreateLinkedTokenSource(ct);
        budget.CancelAfter(LinkFetcher.Timeout);
        ThumbnailImage thumb;
        try
        {
            thumb = provider == "youtube" ? await YouTubeAsync(id, budget.Token) : await VimeoAsync(id, budget.Token);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new LinkPreviewException("link.timeout");
        }
        catch (Exception ex) when (ex is IOException or HttpRequestException or JsonException)
        {
            throw new LinkPreviewException("link.fetch_failed");
        }

        var imageId = await repo.SaveImageAsync(thumb);
        await repo.SaveVideoPosterAsync(provider, id, imageId);
        return new LinkImageDto(imageId, thumb.Width, thumb.Height);
    }

    /// <summary>hqdefault.jpg (480 × 360), else mqdefault.jpg (320 × 180) when that's missing or broken.</summary>
    private async Task<ThumbnailImage> YouTubeAsync(string id, CancellationToken ct)
    {
        var notFound = 0;
        foreach (var size in new[] { "hqdefault", "mqdefault" })
        {
            var url = new Uri($"{options.Value.YouTubeThumbs.TrimEnd('/')}/vi/{id}/{size}.jpg");
            var r = await fetcher.FetchAsync(url, ImageAccept, LinkFetcher.MaxImageBytes, ct);
            if (r.Status is 404 or 410) { notFound++; continue; }
            if (await ImageOf(r, ct) is { } thumb) return thumb;
        }
        throw new LinkPreviewException(notFound == 2 ? "video.not_found" : "link.fetch_failed");
    }

    /// <summary>The oEmbed answer's thumbnail_url, which must itself pass the address checks.</summary>
    private async Task<ThumbnailImage> VimeoAsync(string id, CancellationToken ct)
    {
        var video = Uri.EscapeDataString($"https://vimeo.com/{id}");
        var r = await fetcher.FetchAsync(new Uri($"{options.Value.VimeoOEmbed}?url={video}"), "application/json", 256 * 1024, ct);
        // 403: private, or embedding turned off; 404: no such video.
        if (r.Status is 403 or 404 or 410) throw new LinkPreviewException("video.not_found");
        if (!r.IsSuccess || r.Truncated) throw new LinkPreviewException("link.fetch_failed");

        string? thumbnail;
        using (var doc = JsonDocument.Parse(r.Body))
            thumbnail = doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("thumbnail_url", out var t)
                        && t.ValueKind == JsonValueKind.String ? t.GetString() : null;
        if (thumbnail is null) throw new LinkPreviewException("video.not_found");
        // https only (http too with the Development allowlist, for local stand-ins).
        if (!Uri.TryCreate(thumbnail, UriKind.Absolute, out var thumbUrl)
            || !(thumbUrl.Scheme == Uri.UriSchemeHttps || (fetcher.AllowPrivate && thumbUrl.Scheme == Uri.UriSchemeHttp))
            || !LinkUrl.TryNormalize(thumbUrl, fetcher.AllowPrivate, out var normal, out _))
            throw new LinkPreviewException("link.blocked");

        var image = await fetcher.FetchAsync(normal, ImageAccept, LinkFetcher.MaxImageBytes, ct);
        if (image.Status is 404 or 410) throw new LinkPreviewException("video.not_found");
        return await ImageOf(image, ct) ?? throw new LinkPreviewException("link.fetch_failed");
    }

    /// <summary>A thumbnail from an image response; null when it's no (decodable) image.</summary>
    private static async Task<ThumbnailImage?> ImageOf(FetchedResponse r, CancellationToken ct)
    {
        if (!r.IsSuccess || r.Truncated || r.MediaType is null || !r.MediaType.StartsWith("image/", StringComparison.Ordinal)) return null;
        return await Files.ImageWork.RunAsync(() => Thumbnail.Make(r.Body), ct);
    }

    [GeneratedRegex(@"^[A-Za-z0-9_-]{11}\z")]
    private static partial Regex YouTubeId();

    [GeneratedRegex(@"^[0-9]{1,20}\z")]
    private static partial Regex VimeoId();
}
