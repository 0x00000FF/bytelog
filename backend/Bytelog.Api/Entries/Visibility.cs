namespace Bytelog.Api.Entries;

public enum Visibility
{
    /// <summary>Listed and readable by anyone. The default.</summary>
    Public,
    /// <summary>Never listed; readable by anyone who has the permalink.</summary>
    Unlisted,
    /// <summary>Listed (title and tags only); content is encrypted in the browser with a password.</summary>
    Protected,
    /// <summary>Only the author can see it.</summary>
    Private,
}

public static class VisibilityNames
{
    public static string ToDb(this Visibility v) => v switch
    {
        Visibility.Public => "public",
        Visibility.Unlisted => "unlisted",
        Visibility.Protected => "protected",
        Visibility.Private => "private",
        _ => throw new ArgumentOutOfRangeException(nameof(v)),
    };

    public static Visibility FromDb(string s) => s switch
    {
        "public" => Visibility.Public,
        "unlisted" => Visibility.Unlisted,
        "protected" => Visibility.Protected,
        "private" => Visibility.Private,
        _ => throw new ArgumentOutOfRangeException(nameof(s), s, "Unknown visibility"),
    };

    public static bool TryParse(string? s, out Visibility v)
    {
        v = Visibility.Public;
        if (string.IsNullOrEmpty(s)) return true;
        switch (s.Trim().ToLowerInvariant())
        {
            case "public": v = Visibility.Public; return true;
            case "unlisted": v = Visibility.Unlisted; return true;
            case "protected": v = Visibility.Protected; return true;
            case "private": v = Visibility.Private; return true;
            default: return false;
        }
    }
}
