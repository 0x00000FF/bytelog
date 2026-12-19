using System.Security.Cryptography;
using System.Text;

namespace Bytelog.Api.Setup;

/// <summary>
/// The one-time setup token: whoever installs the server must have read it from the server's log, so a
/// fresh server reachable from the internet cannot be installed by the first stranger to find it. One
/// per process (Setup:Token overrides it, e.g. for automated installs); it stops working once the site is
/// installed, and a new one is made when the site is removed again.
/// </summary>
public sealed class SetupToken
{
    // Crockford base32: no I, L, O, U, so it reads back without ambiguity.
    private const string Alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    private readonly Lock _lock = new();
    private string? _value;
    private bool _spent;

    public static SetupToken Process { get; } = new();

    /// <summary>The current token, made on first use (or taken from <paramref name="configured"/>).</summary>
    public string Current(string? configured)
    {
        lock (_lock)
        {
            if (_value is null || _spent)
            {
                _value = configured is { Length: >= 16 } ? Normalize(configured) : New();
                _spent = false;
            }
            return Format(_value);
        }
    }

    /// <summary>The site is installed: no token opens the wizard any more.</summary>
    public void Spend()
    {
        lock (_lock) _spent = true;
    }

    public bool Matches(string? candidate)
    {
        string? value;
        lock (_lock) value = _spent ? null : _value;
        if (value is null || string.IsNullOrWhiteSpace(candidate)) return false;
        var a = Encoding.ASCII.GetBytes(value);
        var b = Encoding.ASCII.GetBytes(Normalize(candidate));
        return CryptographicOperations.FixedTimeEquals(a, b);
    }

    /// <summary>120 random bits as 24 base32 characters.</summary>
    internal static string New()
    {
        var bytes = RandomNumberGenerator.GetBytes(24);
        return new string([.. bytes.Select(b => Alphabet[b & 31])]);
    }

    /// <summary>Upper case, no separators, and the letters people confuse read as digits.</summary>
    internal static string Normalize(string s)
    {
        var sb = new StringBuilder(s.Length);
        foreach (var c in s.ToUpperInvariant())
        {
            if (c is '-' or ' ' or '\t') continue;
            sb.Append(c switch { 'O' => '0', 'I' or 'L' => '1', _ => c });
        }
        return sb.ToString();
    }

    internal static string Format(string v) => string.Join('-', v.Chunk(4).Select(c => new string(c)));
}
