using System.Text.RegularExpressions;
using Bytelog.Api.LinkPreviews;

namespace Bytelog.Api.CodeEmbeds;

public static class CodeProviders
{
    public const string GitHub = "github";
    public const string GitLab = "gitlab";
    public const string Gitea = "gitea";
    public const string Other = "other";
}

/// <summary>A line range from a URL fragment, 1-based; End is null for a single line.</summary>
public readonly record struct LineSpec(int Start, int? End);

/// <summary>
/// A source file a URL points at. For the git hosts, RefAndPath is "{ref}/{path}" split into
/// segments (unescaped): where the ref ends is only known once the host is asked, since branch
/// names may contain slashes. Kind is Gitea's "commit", "branch" or "tag". For "other", Url is the
/// file itself.
/// </summary>
public sealed record CodeLocation(
    string Provider, Uri Url, string Host, string Repo, string[] RefAndPath, string? Kind, LineSpec? Lines)
{
    /// <summary>scheme://host of the git host (where its API lives, for GitLab and Gitea).</summary>
    public string Origin => Url.GetLeftPart(UriPartial.Authority);
}

/// <summary>Which URLs a code embed accepts, and what they point at.</summary>
public static partial class CodeUrl
{
    /// <summary>
    /// GitHub (github.com blob URLs, raw.githubusercontent.com), GitLab (any host, /-/blob/ or
    /// /-/raw/), Gitea/Forgejo (any host, /src/ or /raw/ with commit|branch|tag) or any other
    /// https URL. Errors: <c>code.url</c>, or <c>link.blocked</c> for a port other than 443.
    /// </summary>
    public static bool TryParse(string? raw, bool anyPort, out CodeLocation location, out string error)
    {
        location = null!;
        if (!LinkUrl.TryNormalize(raw, anyPort, out var url, out error))
        {
            if (error != "link.blocked") error = "code.url";
            return false;
        }
        error = "code.url";
        if (url.Scheme != Uri.UriSchemeHttps) return false;

        var fragment = Uri.TryCreate(raw!.Trim(), UriKind.Absolute, out var original) ? original.Fragment.TrimStart('#') : "";
        // Other fragments (#readme, …) are no range and are ignored.
        LineSpec? lines = TryParseLines(fragment, out var spec) ? spec : null;

        var host = url.IdnHost.ToLowerInvariant();
        var segments = url.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries).Select(Uri.UnescapeDataString).ToArray();
        if (segments.Any(s => s is "." or ".." || s.Contains('\0'))) return false;

        if (host is "github.com" or "www.github.com")
        {
            // /{owner}/{repo}/blob/{ref}/{path}
            if (segments.Length < 5 || segments[2] != "blob") return false;
            location = new CodeLocation(CodeProviders.GitHub, url, "github.com", $"{segments[0]}/{segments[1]}", segments[3..], null, lines);
            return true;
        }
        if (host == "raw.githubusercontent.com")
        {
            // /{owner}/{repo}/{ref}/{path}, also /{owner}/{repo}/refs/heads|tags/{ref}/{path}
            if (segments.Length < 4) return false;
            var rest = segments[2..];
            if (rest.Length >= 4 && rest[0] == "refs" && rest[1] is "heads" or "tags") rest = rest[2..];
            location = new CodeLocation(CodeProviders.GitHub, url, "github.com", $"{segments[0]}/{segments[1]}", rest, null, lines);
            return true;
        }

        // GitLab: /{group}/{subgroup…}/{project}/-/blob|raw/{ref}/{path}
        var dash = Array.IndexOf(segments, "-");
        if (dash >= 2 && dash + 3 < segments.Length && segments[dash + 1] is "blob" or "raw")
        {
            location = new CodeLocation(CodeProviders.GitLab, url, host, string.Join('/', segments[..dash]), segments[(dash + 2)..], null, lines);
            return true;
        }
        // Gitea, Forgejo, Codeberg: /{owner}/{repo}/src|raw/commit|branch|tag/{ref}/{path}
        if (segments.Length >= 6 && segments[2] is "src" or "raw" && segments[3] is "commit" or "branch" or "tag")
        {
            location = new CodeLocation(CodeProviders.Gitea, url, host, $"{segments[0]}/{segments[1]}", segments[4..], segments[3], lines);
            return true;
        }

        // Any other https file (not pinned to anything).
        if (segments.Length == 0) return false;
        location = new CodeLocation(CodeProviders.Other, url, host, "", [], null, lines);
        return true;
    }

    /// <summary>L10, L10-L25 (GitHub, Gitea), L10-25 (GitLab); GitHub's columns (L10C3-L12C1) are dropped.</summary>
    public static bool TryParseLines(string fragment, out LineSpec lines)
    {
        lines = default;
        var m = LineFragment().Match(fragment);
        if (!m.Success || !int.TryParse(m.Groups[1].Value, out var start) || start < 1) return false;
        int? end = null;
        if (m.Groups[2].Success)
        {
            if (!int.TryParse(m.Groups[2].Value, out var e) || e < 1) return false;
            end = e;
        }
        lines = new LineSpec(start, end);
        return true;
    }

    /// <summary>
    /// The range checked against the file: start within it, end clamped to its last line, a
    /// reversed range turned around. Null when there's no range or it starts past the end.
    /// </summary>
    public static (int Start, int End)? Clamp(LineSpec? spec, int totalLines)
    {
        if (spec is not { } s || totalLines < 1) return null;
        var (start, end) = (s.Start, s.End ?? s.Start);
        if (end < start) (start, end) = (end, start);
        if (start > totalLines) return null;
        return (start, Math.Min(end, totalLines));
    }

    /// <summary>The fragment for a range in the host's own style.</summary>
    public static string Fragment(string provider, (int Start, int End)? lines) => lines switch
    {
        null => "",
        var (s, e) when s == e => $"#L{s}",
        var (s, e) => provider == CodeProviders.GitLab ? $"#L{s}-{e}" : $"#L{s}-L{e}",
    };

    /// <summary>Path segments escaped one by one, joined with '/'.</summary>
    public static string EscapePath(IEnumerable<string> segments) => string.Join('/', segments.Select(Uri.EscapeDataString));

    public static bool LooksLikeSha(string s) => s.Length is >= 7 and <= 64 && s.All(char.IsAsciiHexDigit);

    public static bool IsFullSha(string s) => s.Length is 40 or 64 && s.All(char.IsAsciiHexDigit);

    /// <summary>
    /// Where a ref ends in "{ref}/{path}": the longest of <paramref name="refNames"/> that is a
    /// whole-segment prefix and leaves a non-empty path. Null when none is.
    /// </summary>
    public static (string Ref, string[] Path)? SplitByRefs(string[] refAndPath, IEnumerable<string> refNames)
    {
        (string, string[])? best = null;
        var bestLength = 0;
        foreach (var name in refNames)
        {
            var parts = name.Split('/');
            if (parts.Length >= refAndPath.Length || parts.Length <= bestLength) continue;
            if (!parts.AsSpan().SequenceEqual(refAndPath.AsSpan(0, parts.Length))) continue;
            best = (name, refAndPath[parts.Length..]);
            bestLength = parts.Length;
        }
        return best;
    }

    /// <summary>
    /// The ways to read "{ref}/{path}" as ref and path, shortest ref first. Git can't have both
    /// "a" and "a/b" as branches, so the first one the host knows is the branch.
    /// </summary>
    public static IEnumerable<(string Ref, string[] Path)> Splits(string[] refAndPath, int max = 6)
    {
        for (var k = 1; k < refAndPath.Length && k <= max; k++)
            yield return (string.Join('/', refAndPath[..k]), refAndPath[k..]);
    }

    [GeneratedRegex(@"^L(\d{1,9})(?:C\d{1,9})?(?:-L?(\d{1,9})(?:C\d{1,9})?)?\z")]
    private static partial Regex LineFragment();
}
