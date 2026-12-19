using System.Security.Cryptography;
using System.Text;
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
/// own number, so firing requests in parallel cannot slip past the delay or the limit. Failures are
/// also counted per client and subject (the account a password was tried for). A successful attempt
/// takes back its own count and its subject's failures, nothing else: mistyping one's own password
/// and then signing in leaves no delay behind, while guesses at another account stay counted, so
/// signing in to one's own account between them does not start the count over.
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

    // KEYS[1] attempts counter, KEYS[2] this subject's failures from this client; ARGV: window ms.
    private const string SubjectFailScript = """
        local n = redis.call('INCR', KEYS[2])
        local ttl = redis.call('PTTL', KEYS[1])
        if ttl <= 0 then ttl = tonumber(ARGV[1]) end
        redis.call('PEXPIRE', KEYS[2], ttl)
        return n
        """;

    // KEYS[1] attempts counter, KEYS[2] the subject's failures from this client (may not exist): this
    // attempt did not fail, and neither its own count nor its subject's earlier failures count now.
    private const string ForgiveScript = """
        local own = tonumber(redis.call('GET', KEYS[2])) or 0
        redis.call('DEL', KEYS[2])
        local n = tonumber(redis.call('GET', KEYS[1]))
        if n and n > 0 then redis.call('DECRBY', KEYS[1], math.min(n, 1 + own)) end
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

    /// <param name="subject">What was tried (an account), when known: its failures can be taken back by its own success.</param>
    /// <returns>True when this failure blocked the client.</returns>
    public async Task<bool> FailAsync(string clientKey, LoginAttempt attempt, string? subject = null)
    {
        var db = redis.GetDatabase();
        var r = await db.ScriptEvaluateAsync(FailScript, Keys(clientKey), [attempt.Attempt, _o.MaxFailures, BlockMs]);
        if ((long)r == 1) return true;
        if (subject is not null)
            await db.ScriptEvaluateAsync(SubjectFailScript, [Keys(clientKey)[0], SubjectKey(clientKey, subject)], [WindowMs]);
        return false;
    }

    /// <summary>
    /// The attempt succeeded: it stops counting, and so do the earlier failures for the same subject
    /// from this client. Failures for other subjects stay.
    /// </summary>
    public Task SucceedAsync(string clientKey, string? subject = null) =>
        redis.GetDatabase().ScriptEvaluateAsync(ForgiveScript,
            [Keys(clientKey)[0], subject is null ? $"{_o.KeyPrefix}none" : SubjectKey(clientKey, subject)]);

    /// <summary>The subject named the same however it was typed (user names are case-insensitive).</summary>
    public static string PasswordSubject(string username) => "user:" + username.Trim().ToLowerInvariant();

    /// <summary>
    /// Forgets the failures under a key only its owner can succeed at (an account's second step, a
    /// signed-in user's password confirmation). Never for a client address.
    /// </summary>
    public Task ClearAsync(string accountKey) => redis.GetDatabase().KeyDeleteAsync(Keys(accountKey)[0]);

    private long BlockMs => (long)TimeSpan.FromMinutes(_o.BlockMinutes).TotalMilliseconds;
    private long WindowMs => (long)TimeSpan.FromMinutes(_o.WindowMinutes).TotalMilliseconds;

    // Hashed: Redis keeps no list of the names tried from an address.
    private RedisKey SubjectKey(string clientKey, string subject) =>
        $"{_o.KeyPrefix}failed:{clientKey}:{Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(subject)).AsSpan(0, 16))}";

    private RedisKey[] Keys(string clientKey) =>
        [$"{_o.KeyPrefix}attempts:{clientKey}", $"{_o.KeyPrefix}block:{clientKey}"];
}
