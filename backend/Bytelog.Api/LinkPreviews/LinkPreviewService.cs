namespace Bytelog.Api.LinkPreviews;

/// <summary>Makes link previews: from the cache when fresh, otherwise by reading the page.</summary>
public sealed class LinkPreviewService(
    LinkFetcher fetcher, LinkPreviewRepository repo, TimeProvider time, ILogger<LinkPreviewService> logger)
{
    public static readonly TimeSpan CacheFor = TimeSpan.FromDays(7);

    // Decoding images takes memory (up to Thumbnail.MaxPixels × 4 bytes): a few at a time.
    private static readonly SemaphoreSlim DecodeGate = new(2);

    /// <summary>A preview of a URL already passed through <see cref="LinkUrl.TryNormalize(string?, bool, out Uri, out string)"/>.</summary>
    /// <exception cref="LinkPreviewException">The page can't be previewed.</exception>
    public async Task<LinkPreviewDto> GetAsync(Uri normal, bool refresh, CancellationToken ct)
    {
        var key = LinkUrl.Key(normal);
        if (!refresh && await repo.GetAsync(key) is { } cached && cached.FetchedAt > time.GetUtcNow().UtcDateTime - CacheFor)
            return cached;

        using var budget = CancellationTokenSource.CreateLinkedTokenSource(ct);
        budget.CancelAfter(LinkFetcher.Timeout);
        try
        {
            FetchedPage page;
            try { page = await fetcher.GetPageAsync(normal, budget.Token); }
            catch (Exception ex) when (ex is IOException or HttpRequestException) { throw new LinkPreviewException("link.fetch_failed"); }

            var meta = OgParser.Parse(page.Html, page.Charset, page.FinalUrl);
            // Cut off before the end of its head with nothing found in the first megabyte.
            if (meta.IsEmpty && !page.HeadComplete) throw new LinkPreviewException("link.too_large");

            var imageId = meta.Image is { } image ? await ThumbnailAsync(image, budget.Token) : null;
            return await repo.SaveAsync(key, meta, imageId);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new LinkPreviewException("link.timeout");
        }
    }

    /// <summary>The page's image as a stored thumbnail; null when it can't be had (the preview goes without).</summary>
    private async Task<Guid?> ThumbnailAsync(Uri image, CancellationToken ct)
    {
        if (!LinkUrl.TryNormalize(image, fetcher.AllowPrivate, out var url, out _)) return null;
        try
        {
            var bytes = await fetcher.GetImageAsync(url, ct);
            if (bytes is null) return null;
            await DecodeGate.WaitAsync(ct);
            ThumbnailImage? thumb;
            try { thumb = await Task.Run(() => Thumbnail.Make(bytes), ct); }
            finally { DecodeGate.Release(); }
            return thumb is null ? null : await repo.SaveImageAsync(thumb);
        }
        catch (Exception ex) when (ex is LinkPreviewException or IOException or HttpRequestException or OperationCanceledException
                                       or ArgumentException or InvalidOperationException)
        {
            // Unreachable, too large, not an image, out of time: the preview goes without its image.
            logger.LogInformation("No link preview image from {Host}: {Reason}", url.Host, ex.GetType().Name);
            return null;
        }
    }
}
