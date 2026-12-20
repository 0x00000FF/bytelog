using Bytelog.Api.Data;

namespace Bytelog.Api.Entries;

/// <summary>Makes scheduled posts public when their time comes, checking every half minute.</summary>
public sealed class ScheduledPublishingService(EntryRepository entries, ILogger<ScheduledPublishingService> log)
    : BackgroundService
{
    public static readonly TimeSpan Interval = TimeSpan.FromSeconds(30);

    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        using var timer = new PeriodicTimer(Interval);
        do
        {
            try
            {
                var published = await entries.PublishDueAsync(ct: stop);
                if (published.Count > 0) log.LogInformation("Published {Count} scheduled posts", published.Count);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                log.LogWarning(ex, "Scheduled publishing failed");
            }
        } while (await timer.WaitForNextTickAsync(stop));
    }
}
