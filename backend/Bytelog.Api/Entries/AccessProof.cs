using System.Security.Cryptography;
using System.Threading.RateLimiting;

namespace Bytelog.Api.Entries;

/// <summary>
/// A reader's proof that they know a protected post's password. The browser derives the post's
/// key from the password (PBKDF2) and sends <c>HMAC-SHA256(key, "bytelog:access:v1")</c>, 32
/// bytes in base64, in the <see cref="Header"/> header (never in the URL). The server keeps only
/// SHA-256 of that token per post (<c>entries.access_hash</c>) and compares in constant time.
/// The token is never logged.
/// </summary>
public sealed class AccessProof
{
    public const string Header = "X-Bytelog-Access";
    public const int TokenBytes = 32;

    private readonly byte[]? _token;

    /// <param name="token">The decoded token, or null when what was sent is not one.</param>
    public AccessProof(byte[]? token) => _token = token;

    /// <summary>A proof was checked against a post and did not match (the client is throttled on these).</summary>
    public bool Rejected { get; private set; }

    /// <summary>The proof from the request's header, or null when there is none.</summary>
    public static AccessProof? FromRequest(HttpRequest request)
    {
        if (!request.Headers.TryGetValue(Header, out var values)) return null;
        return new AccessProof(TryParse(values.ToString(), out var token) ? token : null);
    }

    public static bool TryParse(string? base64, out byte[] token)
    {
        token = [];
        if (string.IsNullOrWhiteSpace(base64) || base64.Length > 64) return false;
        var buffer = new byte[48];
        if (!Convert.TryFromBase64String(base64.Trim(), buffer, out var n) || n != TokenBytes) return false;
        token = buffer[..TokenBytes];
        return true;
    }

    /// <summary>What is stored for a token: its SHA-256.</summary>
    public static byte[] Hash(byte[] token) => SHA256.HashData(token);

    public static bool Matches(byte[]? storedHash, byte[]? token) =>
        storedHash is { Length: TokenBytes } && token is { Length: TokenBytes }
        && CryptographicOperations.FixedTimeEquals(SHA256.HashData(token), storedHash);

    /// <summary>
    /// Checks the proof against a post's stored hash. A post without one (protected before proofs
    /// existed) accepts nothing, and that is not counted against the client.
    /// </summary>
    public bool Verify(byte[]? storedHash)
    {
        if (storedHash is null) return false;
        var ok = Matches(storedHash, _token);
        if (!ok) Rejected = true;
        return ok;
    }
}

/// <summary>
/// Wrong access proofs per client address: checking one is cheap for the server, so a client gets
/// <see cref="PermitLimit"/> misses per window and is then refused (429) without a check.
/// </summary>
public sealed class AccessProofLimiter : IDisposable
{
    public const int PermitLimit = 20;
    public static readonly TimeSpan Window = TimeSpan.FromMinutes(10);

    private readonly PartitionedRateLimiter<string> _misses;

    public AccessProofLimiter() : this(PermitLimit, Window) { }

    public AccessProofLimiter(int permitLimit, TimeSpan window) =>
        _misses = PartitionedRateLimiter.Create<string, string>(client => RateLimitPartition.GetFixedWindowLimiter(
            client, _ => new FixedWindowRateLimiterOptions { PermitLimit = permitLimit, Window = window, QueueLimit = 0 }));

    /// <summary>The client has used up its misses for now.</summary>
    public bool IsBlocked(string client)
    {
        using var lease = _misses.AttemptAcquire(client, 0);
        return !lease.IsAcquired;
    }

    public void RecordMiss(string client) => _misses.AttemptAcquire(client, 1).Dispose();

    public void Dispose() => _misses.Dispose();
}
