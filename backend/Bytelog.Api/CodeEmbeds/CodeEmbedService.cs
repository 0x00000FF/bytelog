using System.Text;
using System.Text.Json;
using Bytelog.Api.LinkPreviews;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.CodeEmbeds;

public sealed class CodeEmbedOptions
{
    public const string Section = "CodeEmbeds";
    /// <summary>GitHub's REST API (refs and commits). Tests point it at a local stand-in.</summary>
    public string GitHubApi { get; set; } = "https://api.github.com";
    /// <summary>Where GitHub serves raw files.</summary>
    public string GitHubRaw { get; set; } = "https://raw.githubusercontent.com";
}

public sealed record CodeLines(int Start, int End);

public sealed record CodeEmbedDto(
    string Provider, string Host, string Repo, string Path, string? Ref, string Commit, string Url,
    string Language, CodeLines? Lines, int TotalLines, string Code);

/// <summary>
/// Reads a source file from a git host for a code embed, pinned to the commit its ref names now.
/// Public repositories only: no tokens, no cookies, through <see cref="LinkFetcher"/>'s guards.
/// </summary>
public sealed class CodeEmbedService(
    LinkFetcher fetcher, CodeEmbedRepository repo, IMemoryCache memory, IOptions<CodeEmbedOptions> options, TimeProvider time)
{
    /// <summary>A commit's file doesn't change; it's reread after this all the same.</summary>
    public static readonly TimeSpan CacheFor = TimeSpan.FromDays(1);
    /// <summary>Files elsewhere aren't pinned to anything.</summary>
    public static readonly TimeSpan OtherCacheFor = TimeSpan.FromHours(1);
    /// <summary>Which commit a branch names changes: that answer is kept only briefly.</summary>
    public static readonly TimeSpan RefCacheFor = TimeSpan.FromMinutes(2);

    private const string JsonAccept = "application/json";
    private const int MaxApiBytes = 1024 * 1024;

    private sealed record Resolved(string? Ref, string Commit, string[] Path);

    /// <exception cref="LinkPreviewException">code.* (or link.blocked / link.timeout).</exception>
    public async Task<CodeEmbedDto> GetAsync(CodeLocation loc, CancellationToken ct)
    {
        using var budget = CancellationTokenSource.CreateLinkedTokenSource(ct);
        budget.CancelAfter(LinkFetcher.Timeout);
        try
        {
            return await GetCoreAsync(loc, budget.Token);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new LinkPreviewException("link.timeout");
        }
        catch (LinkPreviewException ex) when (ex.Code is "link.fetch_failed" or "link.too_many_redirects" or "link.not_html")
        {
            throw new LinkPreviewException("code.fetch");
        }
        catch (Exception ex) when (ex is IOException or HttpRequestException or JsonException)
        {
            throw new LinkPreviewException("code.fetch");
        }
    }

    private async Task<CodeEmbedDto> GetCoreAsync(CodeLocation loc, CancellationToken ct)
    {
        Resolved resolved;
        Uri raw;
        string permalink, cachePath;
        if (loc.Provider == CodeProviders.Other)
        {
            resolved = new Resolved(null, "", loc.Url.AbsolutePath.Trim('/').Split('/').Select(Uri.UnescapeDataString).ToArray());
            raw = loc.Url;
            permalink = loc.Url.AbsoluteUri;
            cachePath = loc.Url.AbsoluteUri;
        }
        else
        {
            resolved = await ResolveCachedAsync(loc, ct);
            var path = CodeUrl.EscapePath(resolved.Path);
            var repoPath = CodeUrl.EscapePath(loc.Repo.Split('/'));
            (raw, permalink) = loc.Provider switch
            {
                CodeProviders.GitHub => (new Uri($"{options.Value.GitHubRaw.TrimEnd('/')}/{repoPath}/{resolved.Commit}/{path}"),
                    $"https://github.com/{repoPath}/blob/{resolved.Commit}/{path}"),
                CodeProviders.GitLab => (new Uri($"{loc.Origin}/api/v4/projects/{Uri.EscapeDataString(loc.Repo)}/repository/files/"
                                                 + $"{Uri.EscapeDataString(string.Join('/', resolved.Path))}/raw?ref={resolved.Commit}"),
                    $"{loc.Origin}/{repoPath}/-/blob/{resolved.Commit}/{path}"),
                _ => (new Uri($"{loc.Origin}/{repoPath}/raw/commit/{resolved.Commit}/{path}"),
                    $"{loc.Origin}/{repoPath}/src/commit/{resolved.Commit}/{path}"),
            };
            cachePath = string.Join('/', resolved.Path);
        }

        var ttl = loc.Provider == CodeProviders.Other ? OtherCacheFor : CacheFor;
        var cached = await repo.GetAsync(loc.Host, loc.Repo, resolved.Commit, cachePath);
        string code;
        int total;
        if (cached is not null && cached.FetchedAt > time.GetUtcNow().UtcDateTime - ttl)
            (code, total) = (cached.Code, cached.TotalLines);
        else
        {
            code = await ReadFileAsync(raw, loc.Provider != CodeProviders.Other, ct);
            total = CodeText.CountLines(code);
            await repo.SaveAsync(loc.Host, loc.Repo, resolved.Commit, cachePath, code, total);
        }

        var lines = CodeUrl.Clamp(loc.Lines, total);
        var displayPath = string.Join('/', resolved.Path);
        return new CodeEmbedDto(loc.Provider, loc.Host, loc.Repo, displayPath, resolved.Ref, resolved.Commit,
            permalink + CodeUrl.Fragment(loc.Provider, lines), CodeText.LanguageOf(displayPath),
            lines is var (s, e) ? new CodeLines(s, e) : null, total, code);
    }

    private async Task<string> ReadFileAsync(Uri raw, bool fromGitHost, CancellationToken ct)
    {
        var r = await fetcher.FetchAsync(raw, "text/plain, */*;q=0.1", CodeText.MaxBytes, ct);
        Check(r);
        if (r.Truncated) throw new LinkPreviewException("code.too_large");
        if (!CodeText.IsTextType(r.MediaType, fromGitHost)) throw new LinkPreviewException("code.unsupported");
        return CodeText.Decode(r.Body, r.Charset) ?? throw new LinkPreviewException("code.binary");
    }

    /// <summary>Throws for anything but 2xx: not found, rate-limited, or another failure.</summary>
    private static void Check(FetchedResponse r)
    {
        if (r.IsSuccess) return;
        if (IsRateLimited(r)) throw new LinkPreviewException("code.rate_limited");
        if (r.Status is 404 or 410 or 422) throw new LinkPreviewException("code.not_found");
        throw new LinkPreviewException("code.fetch");
    }

    private static bool IsRateLimited(FetchedResponse r) =>
        r.Status == 429 || (r.Status == 403 && (r.Header("x-ratelimit-remaining") == "0" || r.Header("ratelimit-remaining") == "0"));

    /// <summary>
    /// An answer that may be "no such ref": null for 404 or 422 (where another split may still be
    /// tried), an exception for rate limits and other failures.
    /// </summary>
    private static FetchedResponse? Found(FetchedResponse r)
    {
        if (r.IsSuccess) return r;
        if (!IsRateLimited(r) && r.Status is 404 or 422) return null;
        Check(r);
        return null;
    }

    private async Task<Resolved> ResolveCachedAsync(CodeLocation loc, CancellationToken ct)
    {
        var key = $"code-ref|{loc.Provider}|{loc.Host}|{loc.Repo}|{loc.Kind}|{string.Join('/', loc.RefAndPath)}";
        if (memory.TryGetValue(key, out Resolved? hit) && hit is not null) return hit;
        var resolved = loc.Provider switch
        {
            CodeProviders.GitHub => await ResolveGitHubAsync(loc, ct),
            CodeProviders.GitLab => await ResolveGitLabAsync(loc, ct),
            _ => await ResolveGiteaAsync(loc, ct),
        };
        // A full commit sha always names the same commit; branches move.
        memory.Set(key, resolved, CodeUrl.IsFullSha(resolved.Ref ?? "") ? CacheFor : RefCacheFor);
        return resolved;
    }

    // ---- GitHub ------------------------------------------------------------------------------

    private string GitHubRepoApi(CodeLocation loc) => $"{options.Value.GitHubApi.TrimEnd('/')}/repos/{CodeUrl.EscapePath(loc.Repo.Split('/'))}";

    private async Task<Resolved> ResolveGitHubAsync(CodeLocation loc, CancellationToken ct)
    {
        var segs = loc.RefAndPath;
        var first = segs[0];
        if (CodeUrl.LooksLikeSha(first) || first == "HEAD")
        {
            if (await GitHubCommitAsync(loc, first, ct) is { } sha) return new Resolved(first, sha, segs[1..]);
        }

        foreach (var ns in new[] { "heads", "tags" })
        {
            var r = Found(await fetcher.FetchAsync(
                new Uri($"{GitHubRepoApi(loc)}/git/matching-refs/{ns}/{Uri.EscapeDataString(first)}"), "application/vnd.github+json", MaxApiBytes, ct));
            if (r is null) throw new LinkPreviewException("code.not_found"); // no such repository
            if (r.Truncated) throw new LinkPreviewException("code.fetch");

            var refs = new Dictionary<string, (string Sha, string Type)>(StringComparer.Ordinal);
            using (var doc = JsonDocument.Parse(r.Body))
            {
                if (doc.RootElement.ValueKind != JsonValueKind.Array) throw new LinkPreviewException("code.fetch");
                var prefix = $"refs/{ns}/";
                foreach (var item in doc.RootElement.EnumerateArray())
                {
                    var name = item.TryGetProperty("ref", out var n) ? n.GetString() : null;
                    if (name is null || !name.StartsWith(prefix, StringComparison.Ordinal)) continue;
                    var obj = item.TryGetProperty("object", out var o) ? o : default;
                    var sha = obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty("sha", out var s) ? s.GetString() : null;
                    var type = obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty("type", out var t) ? t.GetString() : null;
                    if (sha is not null) refs[name[prefix.Length..]] = (sha, type ?? "");
                }
            }

            if (CodeUrl.SplitByRefs(segs, refs.Keys) is not { } split) continue;
            var (refSha, refType) = refs[split.Ref];
            // An annotated tag points at a tag object; ask which commit it is.
            var commit = refType == "commit" && CodeUrl.IsFullSha(refSha)
                ? refSha
                : await GitHubCommitAsync(loc, $"{ns}/{split.Ref}", ct) ?? throw new LinkPreviewException("code.not_found");
            return new Resolved(split.Ref, commit.ToLowerInvariant(), split.Path);
        }
        throw new LinkPreviewException("code.not_found");
    }

    /// <summary>The full sha a ref or (short) sha names, or null if GitHub knows none.</summary>
    private async Task<string?> GitHubCommitAsync(CodeLocation loc, string reference, CancellationToken ct)
    {
        var r = Found(await fetcher.FetchAsync(
            new Uri($"{GitHubRepoApi(loc)}/commits/{CodeUrl.EscapePath(reference.Split('/'))}"), "application/vnd.github.sha", 1024, ct));
        if (r is null) return null;
        var sha = Encoding.ASCII.GetString(r.Body).Trim();
        return CodeUrl.IsFullSha(sha) ? sha.ToLowerInvariant() : throw new LinkPreviewException("code.fetch");
    }

    // ---- GitLab ------------------------------------------------------------------------------

    private async Task<Resolved> ResolveGitLabAsync(CodeLocation loc, CancellationToken ct)
    {
        var api = $"{loc.Origin}/api/v4/projects/{Uri.EscapeDataString(loc.Repo)}/repository/commits/";
        foreach (var (reference, path) in CodeUrl.Splits(loc.RefAndPath))
        {
            var r = Found(await fetcher.FetchAsync(new Uri(api + Uri.EscapeDataString(reference)), JsonAccept, MaxApiBytes, ct));
            if (r is null) continue;
            if (ShaOf(r, "id") is { } sha) return new Resolved(reference, sha, path);
            throw new LinkPreviewException("code.fetch");
        }
        throw new LinkPreviewException("code.not_found");
    }

    // ---- Gitea, Forgejo ----------------------------------------------------------------------

    private async Task<Resolved> ResolveGiteaAsync(CodeLocation loc, CancellationToken ct)
    {
        var api = $"{loc.Origin}/api/v1/repos/{CodeUrl.EscapePath(loc.Repo.Split('/'))}";
        // A commit is one segment; branches and tags may have slashes.
        var splits = loc.Kind == "commit" ? CodeUrl.Splits(loc.RefAndPath, max: 1) : CodeUrl.Splits(loc.RefAndPath);
        foreach (var (reference, path) in splits)
        {
            var r = Found(await fetcher.FetchAsync(
                new Uri($"{api}/commits?sha={Uri.EscapeDataString(reference)}&limit=1&stat=false&verification=false&files=false"),
                JsonAccept, MaxApiBytes, ct));
            if (r is null) continue;
            using var doc = JsonDocument.Parse(r.Body);
            if (doc.RootElement.ValueKind != JsonValueKind.Array) throw new LinkPreviewException("code.fetch");
            if (doc.RootElement.GetArrayLength() == 0) continue;
            var first = doc.RootElement[0];
            var sha = first.TryGetProperty("sha", out var s) ? s.GetString() : null;
            if (sha is null || !CodeUrl.IsFullSha(sha)) throw new LinkPreviewException("code.fetch");
            // A short sha must name this commit, not merely be a branch whose tip it is.
            if (loc.Kind == "commit" && !sha.StartsWith(reference, StringComparison.OrdinalIgnoreCase)) continue;
            return new Resolved(reference, sha.ToLowerInvariant(), path);
        }
        throw new LinkPreviewException("code.not_found");
    }

    private static string? ShaOf(FetchedResponse r, string property)
    {
        using var doc = JsonDocument.Parse(r.Body);
        return doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty(property, out var v)
               && v.GetString() is { } sha && CodeUrl.IsFullSha(sha) ? sha.ToLowerInvariant() : null;
    }
}
