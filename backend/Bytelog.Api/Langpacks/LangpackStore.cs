using System.Text.Json;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Langpacks;

/// <summary>
/// A language pack. For a built-in one (ko, en, ja) <see cref="Texts"/> are the admin's changes to
/// the shipped texts and <see cref="Base"/> is itself; for another, its own texts and the built-in
/// pack missing ones come from.
/// </summary>
public sealed record Langpack(string Code, string Name, string Base, bool Builtin, bool Enabled,
    IReadOnlyDictionary<string, string> Texts, DateTimeOffset UpdatedAt)
{
    public string Dir => LangCode.Direction(Code);
    /// <summary>Changes with every save: for caches.</summary>
    public string Version => UpdatedAt.ToUnixTimeMilliseconds().ToString(System.Globalization.CultureInfo.InvariantCulture);
}

public enum LangpackUpdate { Ok, NotFound, LastBuiltin }

/// <summary>language_packs, all of it kept in memory for a few seconds (every page needs it).</summary>
public sealed class LangpackStore(NpgsqlDataSource db, TimeProvider clock)
{
    private static readonly TimeSpan Ttl = TimeSpan.FromSeconds(10);
    private IReadOnlyList<Langpack>? _all;
    private DateTimeOffset _loadedAt;

    private sealed record Row(string Code, string Name, string Base, bool Builtin, bool Enabled, string Messages, DateTime UpdatedAt);

    /// <summary>Every pack: the built-in ones in their order, then the others by code.</summary>
    public async Task<IReadOnlyList<Langpack>> ListAsync()
    {
        if (_all is { } cached && clock.GetUtcNow() - _loadedAt < Ttl) return cached;
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<Row>(
            "SELECT code, name, base, builtin, enabled, messages::text AS messages, updated_at AS updatedat FROM language_packs");
        var list = rows.Select(ToPack)
            .OrderBy(p => p.Builtin ? Array.IndexOf(LangCode.Builtin, p.Code) : LangCode.Builtin.Length)
            .ThenBy(p => p.Code, StringComparer.Ordinal)
            .ToList();
        (_all, _loadedAt) = (list, clock.GetUtcNow());
        return list;
    }

    public async Task<Langpack?> GetAsync(string code) => (await ListAsync()).FirstOrDefault(p => p.Code == code);

    /// <summary>A built-in pack's changes (none when it isn't there).</summary>
    public static Func<string, IReadOnlyDictionary<string, string>> ChangesOf(IReadOnlyList<Langpack> all) =>
        code => all.FirstOrDefault(p => p.Code == code && p.Builtin)?.Texts ?? new Dictionary<string, string>();

    /// <summary>The language pages fall back to: the first built-in pack switched on.</summary>
    public static string DefaultOf(IReadOnlyList<Langpack> all) =>
        all.FirstOrDefault(p => p.Builtin && p.Enabled)?.Code ?? LangCode.Builtin[0];

    private static Langpack ToPack(Row r)
    {
        var texts = new Dictionary<string, string>();
        using (var doc = JsonDocument.Parse(r.Messages))
            LangpackRules.TryFlatten(doc.RootElement, out texts, []);
        return new Langpack(r.Code, r.Name, r.Base, r.Builtin, r.Enabled, texts, new DateTimeOffset(DateTime.SpecifyKind(r.UpdatedAt, DateTimeKind.Utc)));
    }

    public void Invalidate() => _all = null;

    /// <summary>
    /// The languages posts may be written in and translated into: the built-in ones (always), then
    /// the packs switched on.
    /// </summary>
    public async Task<IReadOnlyList<string>> PostLanguagesAsync() =>
        [.. LangCode.Builtin, .. (await ListAsync()).Where(p => !p.Builtin && p.Enabled).Select(p => p.Code)];

    /// <summary>The post languages, for an entry endpoint; <paramref name="keep"/> (a post's own language) stays one.</summary>
    public static async Task<IReadOnlyList<string>> PostLanguagesAsync(HttpContext ctx, string? keep = null)
    {
        var langs = await ctx.RequestServices.GetRequiredService<LangpackStore>().PostLanguagesAsync();
        return keep is null || langs.Contains(keep) ? langs : [.. langs, keep];
    }

    /// <summary>False when a pack with the code is already there.</summary>
    public async Task<bool> CreateAsync(string code, string name, string baseCode, bool enabled)
    {
        await using var conn = await db.OpenConnectionAsync();
        var n = await conn.ExecuteAsync("""
            INSERT INTO language_packs (code, name, base, builtin, enabled) VALUES (@code, @name, @baseCode, false, @enabled)
            ON CONFLICT (code) DO NOTHING
            """, new { code, name, baseCode, enabled });
        Invalidate();
        return n > 0;
    }

    /// <summary>
    /// Changes what is given (null keeps it). A built-in pack keeps its name and base, and the last
    /// built-in pack switched on stays on.
    /// </summary>
    public async Task<LangpackUpdate> UpdateAsync(string code, string? name, string? baseCode, bool? enabled,
        IEnumerable<KeyValuePair<string, string>>? texts)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var packs = (await conn.QueryAsync<(string Code, bool Builtin, bool Enabled)>(
            "SELECT code, builtin, enabled FROM language_packs ORDER BY code FOR UPDATE", transaction: tx)).ToList();
        var pack = packs.FirstOrDefault(p => p.Code == code);
        if (pack.Code is null) return LangpackUpdate.NotFound;
        if (enabled == false && pack.Builtin && pack.Enabled && !packs.Any(p => p.Builtin && p.Enabled && p.Code != code))
            return LangpackUpdate.LastBuiltin;

        var messages = texts is null ? null : LangpackRules.Unflatten(texts).ToJsonString();
        await conn.ExecuteAsync("""
            UPDATE language_packs SET
                name = CASE WHEN builtin THEN name ELSE COALESCE(@name, name) END,
                base = CASE WHEN builtin THEN base ELSE COALESCE(@baseCode, base) END,
                enabled = COALESCE(@enabled, enabled),
                messages = COALESCE(@messages::jsonb, messages),
                updated_at = now()
            WHERE code = @code
            """, new { code, name, baseCode, enabled, messages }, tx);
        await tx.CommitAsync();
        Invalidate();
        return LangpackUpdate.Ok;
    }

    /// <summary>Removes a pack that is not built in; false when there is none.</summary>
    public async Task<bool> DeleteAsync(string code)
    {
        await using var conn = await db.OpenConnectionAsync();
        var n = await conn.ExecuteAsync("DELETE FROM language_packs WHERE code = @code AND NOT builtin", new { code });
        Invalidate();
        return n > 0;
    }
}
