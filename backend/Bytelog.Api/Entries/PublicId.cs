using System.Security.Cryptography;

namespace Bytelog.Api.Entries;

/// <summary>Random, unguessable entry ids (base62, 12 chars, ~71 bits) — what makes 'unlisted' meaningful.</summary>
public static class PublicId
{
    public const int Length = 12;
    private const string Alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

    public static string New() => RandomNumberGenerator.GetString(Alphabet, Length);

    public static bool IsValid(string? s) =>
        s is { Length: Length } && s.All(c => c is >= '0' and <= '9' or >= 'A' and <= 'Z' or >= 'a' and <= 'z');
}
