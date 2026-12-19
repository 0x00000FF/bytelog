using Microsoft.Extensions.Options;
using StackExchange.Redis;

namespace Bytelog.Api.Auth;

public sealed class LoginThrottleOptions
{
    public const string Section = "Security:LoginThrottle";

    /// <summary>Failures are counted within this window, starting at the first failure.</summary>
    public int WindowMinutes { get; set; } = 15;
    /// <summary>Each earlier failure in the window delays the next attempt by this much (3s, 6s, 9s, ...).</summary>
    public int DelayStepSeconds { get; set; } = 3;
    /// <summary>After this many failures the client is blocked.</summary>
    public int MaxFailures { get; set; } = 5;
    public int BlockMinutes { get; set; } = 30;
    public string KeyPrefix { get; set; } = "bytelog:login:";
}

/// <param name="Blocked">The client is blocked; reject without checking the password.</param>
/// <param name="RetryAfter">How long the block still lasts.</param>
/// <param name="Delay">How long to wait before checking the password.</param>
/// <param name="Attempt">This attempt's number in the current window, starting at 1.</param>
public readonly record struct LoginAttempt(bool Blocked, TimeSpan RetryAfter, TimeSpan Delay, long Attempt);

/// <summary>
/// Login brute-force throttle in Redis, per client address.
/// <para>
/// An attempt is counted when it starts, not when it fails: concurrent attempts each get their
/// own number, so firing requests in parallel cannot slip past the delay or the limit. A
/// successful attempt takes back its own count and nothing else: the failures before it stay, so
/// signing in to one's own account between guesses at another does not start the count over.
/// The n-th attempt in the window waits (n-1) × step before the password is checked; the
/// MaxFailures-th failure blocks the client for BlockMinutes.
/// </para>
/// </summary>
public sealed class LoginThrottle(IConnectionMultiplexer redis, IOptions<LoginThrottleOptions> options)
{
    // KEYS[1] attempts counter, KEYS[2] block flag; ARGV: window ms, max failures, block ms
    private const string BeginScript = """
        local blocked = redis.call('PTTL', KEYS[2])
        if blocked > 0 then return {-1, blocked} end
        local n = redis.call('INCR', KEYS[1])
        if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
        if n > tonumber(ARGV[2]) then
          redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
          redis.call('DEL', KEYS[1])
          return {-1, tonumber(ARGV[3])}
        end
        return {n, 0}
        """;

    // KEYS[1] attempts counter, KEYS[2] block flag; ARGV: attempt number, max failures, block ms
    private const string FailScript = """
        if tonumber(ARGV[1]) >= tonumber(ARGV[2]) then
          redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
          redis.call('DEL', KEYS[1])
          return 1
        end
        return 0
        """;

    // KEYS[1] attempts counter: this attempt did not fail, so it is not counted.
    private const string ForgiveScript = """
        local n = tonumber(redis.call('GET', KEYS[1]))
        if n and n > 0 then redis.call('DECR', KEYS[1]) end
        return 0
        """;

    private readonly LoginThrottleOptions _o = options.Value;

    public async Task<LoginAttempt> BeginAsync(string clientKey)
    {
        var r = (RedisResult[])(await redis.GetDatabase().ScriptEvaluateAsync(
            BeginScript, Keys(clientKey),
            [(long)TimeSpan.FromMinutes(_o.WindowMinutes).TotalMilliseconds, _o.MaxFailures, BlockMs]))!;
        var n = (long)r[0];
        if (n < 0) return new LoginAttempt(true, TimeSpan.FromMilliseconds((long)r[1]), TimeSpan.Zero, 0);
        return new LoginAttempt(false, TimeSpan.Zero, TimeSpan.FromSeconds((n - 1) * _o.DelayStepSeconds), n);
    }

    /// <returns>True when this failure blocked the client.</returns>
    public async Task<bool> FailAsync(string clientKey, LoginAttempt attempt)
    {
        var r = await redis.GetDatabase().ScriptEvaluateAsync(
            FailScript, Keys(clientKey), [attempt.Attempt, _o.MaxFailures, BlockMs]);
        return (long)r == 1;
    }

    /// <summary>The attempt succeeded: it stops counting, the failures around it do not.</summary>
    public Task SucceedAsync(string clientKey) =>
        redis.GetDatabase().ScriptEvaluateAsync(ForgiveScript, [Keys(clientKey)[0]]);

    /// <summary>
    /// Forgets the failures under a key only its owner can succeed at (an account's second step, a
    /// signed-in user's password confirmation). Never for a client address.
    /// </summary>
    public Task ClearAsync(string accountKey) => redis.GetDatabase().KeyDeleteAsync(Keys(accountKey)[0]);

    private long BlockMs => (long)TimeSpan.FromMinutes(_o.BlockMinutes).TotalMilliseconds;

    private RedisKey[] Keys(string clientKey) =>
        [$"{_o.KeyPrefix}attempts:{clientKey}", $"{_o.KeyPrefix}block:{clientKey}"];
}
