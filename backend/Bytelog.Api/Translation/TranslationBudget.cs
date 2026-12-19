namespace Bytelog.Api.Translation;

/// <summary>
/// How many translations a member's posts get in a day. The provider is paid with the site's key,
/// and saving a post (or retrying) asks for its translations again: without a limit one account
/// could keep the worker, and the bill, running around the clock. Kept in memory: a restart starts
/// the day over, which is as much as it needs to hold.
/// </summary>
public sealed class TranslationBudget(int perDay, TimeProvider clock)
{
    private static readonly TimeSpan Day = TimeSpan.FromHours(24);
    private readonly Dictionary<long, Queue<DateTimeOffset>> _spent = [];

    /// <summary>Counts one translation for the author; false when the day's are used up.</summary>
    public bool TrySpend(long authorId)
    {
        var now = clock.GetUtcNow();
        lock (_spent)
        {
            if (!_spent.TryGetValue(authorId, out var times)) _spent[authorId] = times = new Queue<DateTimeOffset>();
            while (times.Count > 0 && now - times.Peek() >= Day) times.Dequeue();
            if (times.Count >= perDay) return false;
            times.Enqueue(now);
            return true;
        }
    }
}
