namespace Bytelog.Api.Files;

/// <summary>
/// Decoding a picture takes memory by its pixels, not its file size (a few hundred kilobytes can
/// hold a hundred million pixels), and a core for as long as it lasts. Every decode in the process
/// (converted uploads, EXIF, thumbnails, link and video previews) waits here, so however many
/// requests arrive at once, only a few pictures are open at a time.
/// </summary>
public static class ImageWork
{
    public const int AtOnce = 2;
    private static readonly SemaphoreSlim Gate = new(AtOnce);

    public static async Task<T> RunAsync<T>(Func<T> decode, CancellationToken ct)
    {
        await Gate.WaitAsync(ct);
        try { return await Task.Run(decode, ct); }
        finally { Gate.Release(); }
    }
}
