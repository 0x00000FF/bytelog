using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Bytelog.Api.Translation;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;

namespace Bytelog.Api.Langpacks;

public sealed record LangpackInfoDto(string Code, string Name, string Dir, string Base, bool Builtin);
/// <param name="Default">The language pages fall back to: the first built-in pack switched on.</param>
public sealed record LangpackListDto(IReadOnlyList<LangpackInfoDto> Packs, string Default);
/// <param name="Messages">A built-in pack's texts: the admin's changes over the shipped ones.</param>
public sealed record LangpackLayerDto(string Code, JsonObject Messages);
/// <param name="Messages">The pack's own texts (for a built-in one, the admin's changes).</param>
/// <param name="Fallbacks">The built-in packs missing texts come from, in order, with their changes.</param>
public sealed record LangpackDto(string Code, string Name, string Dir, string Base, bool Builtin, JsonObject Messages,
    IReadOnlyList<LangpackLayerDto> Fallbacks, string Version);

/// <param name="Filled">Texts the pack has, of <paramref name="Total"/> (all of them for a built-in pack).</param>
/// <param name="Changed">Texts the admin changed (built-in) or wrote (other packs).</param>
public sealed record LangpackAdminDto(string Code, string Name, string Dir, string Base, bool Builtin, bool Enabled,
    int Filled, int Total, int Changed, DateTimeOffset UpdatedAt);
/// <param name="Llm">An LLM is set up and switched on: the editor offers to fill missing texts.</param>
public sealed record LangpackAdminListDto(IReadOnlyList<LangpackAdminDto> Packs, bool Llm);
/// <param name="Reference">What the texts are checked against and shown next to.</param>
/// <param name="Plural">Keys of plural messages (paths).</param>
public sealed record LangpackDetailDto(LangpackAdminDto Pack, JsonObject Messages, JsonObject Reference,
    IReadOnlyList<string[]> Plural, bool Llm);

public sealed record LangpackCreateInput(string? Code, string? Name, string? Base, bool? Enabled);
/// <param name="Messages">All of the pack's texts (replacing them), as a nested object; null keeps them.</param>
public sealed record LangpackUpdateInput(string? Name, string? Base, bool? Enabled, JsonElement? Messages);
/// <param name="Content">The file's text.</param>
/// <param name="Apply">False only checks it.</param>
public sealed record LangpackImportInput(string? Content, bool Apply);
public sealed record LangpackIssueDto(string[] Key, string Code);
/// <param name="FileCode">The code the file names, when it names one.</param>
public sealed record LangpackImportDto(int Added, int Changed, int Removed, int Unchanged, IReadOnlyList<LangpackIssueDto> Issues,
    int IssueCount, string? FileCode, bool Applied);
public sealed record LangpackFillInput(string[][]? Keys);
public sealed record LangpackSuggestionDto(string[] Key, string Value);
public sealed record LangpackFillDto(IReadOnlyList<LangpackSuggestionDto> Suggestions, IReadOnlyList<LangpackIssueDto> Rejected);

/// <summary>
/// Language packs. Anyone may list the packs switched on and read their texts (the site shows them
/// anyway); creating, changing, importing and removing them is for admins.
/// </summary>
public static class LangpackEndpoints
{
    /// <summary>Issues listed in one answer; the count says how many there were.</summary>
    public const int MaxIssuesListed = 200;
    /// <summary>Texts the LLM is asked for in one request.</summary>
    public const int MaxFillKeys = 80;

    private static readonly JsonSerializerOptions FileJson = new()
    {
        WriteIndented = true,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    public static void AddLangpacks(IServiceCollection services)
    {
        services.AddSingleton(_ => LangpackCatalog.Builtin);
        services.AddSingleton<LangpackStore>();
        services.AddSingleton<LangpackFiller>();
    }

    public static void MapLangpackEndpoints(IEndpointRouteBuilder app, RouteGroupBuilder admin)
    {
        app.MapGet("/api/langpacks", List).WithTags("Langpacks");
        app.MapGet("/api/langpacks/{code}", Get).WithTags("Langpacks");

        var limit = new RequestSizeLimitAttribute(LangpackRules.MaxBytes + 64 * 1024);
        admin.MapGet("/langpacks", AdminList);
        admin.MapGet("/langpacks/{code}", AdminGet);
        admin.MapGet("/langpacks/{code}/export", Export);
        admin.MapPost("/langpacks", Create).RequireRateLimiting("langpack");
        admin.MapPut("/langpacks/{code}", Update).RequireRateLimiting("langpack").WithMetadata(limit);
        admin.MapDelete("/langpacks/{code}", Delete).RequireRateLimiting("langpack");
        admin.MapPost("/langpacks/{code}/import", Import).RequireRateLimiting("langpack").WithMetadata(limit);
        admin.MapPost("/langpacks/{code}/fill", Fill).RequireRateLimiting("langpack-fill");
    }

    private static LangpackInfoDto Info(Langpack p) => new(p.Code, p.Name, p.Dir, p.Base, p.Builtin);

    private static async Task<Ok<LangpackListDto>> List(LangpackStore store, HttpContext ctx)
    {
        var all = await store.ListAsync();
        ctx.Response.Headers.CacheControl = "no-cache";
        return TypedResults.Ok(new LangpackListDto(all.Where(p => p.Enabled).Select(Info).ToList(), LangpackStore.DefaultOf(all)));
    }

    /// <summary>A pack switched on, with the built-in packs it falls back to (their changes show through it).</summary>
    private static async Task<Results<Ok<LangpackDto>, NotFound>> Get(string code, LangpackStore store, LangpackCatalog catalog, HttpContext ctx)
    {
        var all = await store.ListAsync();
        var pack = all.FirstOrDefault(p => p.Code == code && p.Enabled);
        if (pack is null) return TypedResults.NotFound();
        var changes = LangpackStore.ChangesOf(all);
        var chain = (pack.Builtin ? [] : new[] { pack.Base }).Concat(pack.Code == "ko" || pack.Base == "ko" ? [] : new[] { "ko" });
        var fallbacks = chain.Select(c => new LangpackLayerDto(c, LangpackRules.Unflatten(catalog.Ordered(changes(c))))).ToList();
        ctx.Response.Headers.CacheControl = "no-cache";
        return TypedResults.Ok(new LangpackDto(pack.Code, pack.Name, pack.Dir, pack.Base, pack.Builtin,
            LangpackRules.Unflatten(catalog.Ordered(pack.Texts)), fallbacks, pack.Version));
    }

    private static LangpackAdminDto AdminDto(Langpack p, LangpackCatalog catalog, IReadOnlyList<Langpack> all)
    {
        var reference = catalog.Reference(p, LangpackStore.ChangesOf(all));
        // A built-in pack has every text (its changes only replace some).
        var (filled, total) = LangpackRules.Completeness(catalog.Keys, p.Builtin ? reference : p.Texts, reference, catalog.Plural);
        return new LangpackAdminDto(p.Code, p.Name, p.Dir, p.Base, p.Builtin, p.Enabled, filled, total, p.Texts.Count, p.UpdatedAt);
    }

    private static async Task<bool> LlmReady(LlmSettingsStore llm)
    {
        var s = await llm.GetAsync();
        return s.Configured && llm.Target(s) is not null;
    }

    private static async Task<Ok<LangpackAdminListDto>> AdminList(LangpackStore store, LangpackCatalog catalog, LlmSettingsStore llm)
    {
        store.Invalidate();   // the admin sees what is stored, not what another instance cached
        var all = await store.ListAsync();
        return TypedResults.Ok(new LangpackAdminListDto(all.Select(p => AdminDto(p, catalog, all)).ToList(), await LlmReady(llm)));
    }

    private static async Task<Results<Ok<LangpackDetailDto>, NotFound>> AdminGet(
        string code, LangpackStore store, LangpackCatalog catalog, LlmSettingsStore llm)
    {
        store.Invalidate();
        var all = await store.ListAsync();
        if (all.FirstOrDefault(p => p.Code == code) is not { } pack) return TypedResults.NotFound();
        var reference = catalog.Reference(pack, LangpackStore.ChangesOf(all));
        return TypedResults.Ok(new LangpackDetailDto(AdminDto(pack, catalog, all),
            LangpackRules.Unflatten(catalog.Ordered(pack.Texts)),
            LangpackRules.Unflatten(catalog.Ordered(reference)),
            catalog.Plural.Select(LangpackRules.PathOf).ToList(),
            await LlmReady(llm)));
    }

    private static async Task<Results<Created<LangpackAdminDto>, ValidationProblem>> Create(
        LangpackCreateInput input, LangpackStore store, LangpackCatalog catalog)
    {
        var errors = new Dictionary<string, string[]>();
        if (!LangCode.TryNormalize(input.Code, out var code, out var codeError)) errors["code"] = [codeError!];
        var name = LangpackRules.NormalizeName(input.Name);
        if (name is null) errors["name"] = ["langpack.name"];
        var baseCode = input.Base?.Trim().ToLowerInvariant();
        if (!LangCode.IsBuiltin(baseCode)) errors["base"] = ["langpack.base"];
        if (errors.Count == 0 && LangCode.IsBuiltin(code)) errors["code"] = ["langpack.code_taken"];
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);
        if (!await store.CreateAsync(code, name!, baseCode!, input.Enabled ?? false))
            return TypedResults.ValidationProblem(new Dictionary<string, string[]> { ["code"] = ["langpack.code_taken"] });
        var all = await store.ListAsync();
        return TypedResults.Created($"/api/admin/langpacks/{code}", AdminDto(all.First(p => p.Code == code), catalog, all));
    }

    private static ValidationProblem Invalid(string field, string code, IReadOnlyList<LangpackIssue>? issues = null) =>
        TypedResults.ValidationProblem(new Dictionary<string, string[]> { [field] = [code] },
            extensions: issues is null ? null : new Dictionary<string, object?>
            {
                ["issues"] = issues.Take(MaxIssuesListed).Select(i => new LangpackIssueDto(i.Key, i.Code)).ToList(),
                ["issueCount"] = issues.Count,
            });

    private static async Task<Results<Ok<LangpackAdminDto>, NotFound, ValidationProblem, ProblemHttpResult>> Update(
        string code, LangpackUpdateInput input, LangpackStore store, LangpackCatalog catalog)
    {
        store.Invalidate();
        var all = await store.ListAsync();
        if (all.FirstOrDefault(p => p.Code == code) is not { } pack) return TypedResults.NotFound();

        string? name = null, baseCode = null;
        if (input.Name is not null && !pack.Builtin && (name = LangpackRules.NormalizeName(input.Name)) is null)
            return Invalid("name", "langpack.name");
        if (input.Base is not null && !pack.Builtin && !LangCode.IsBuiltin(baseCode = input.Base.Trim().ToLowerInvariant()))
            return Invalid("base", "langpack.base");

        Dictionary<string, string>? texts = null;
        if (input.Messages is { } tree && tree.ValueKind != JsonValueKind.Null)
        {
            var issues = new List<LangpackIssue>();
            if (!LangpackRules.TryFlatten(tree, out var raw, issues)) return Invalid("messages", "langpack.format");
            // Checked against the base the pack will have after this save.
            var target = baseCode is null ? pack : pack with { Base = baseCode };
            var (clean, invalid) = LangpackRules.Validate(raw, catalog.Known, catalog.Reference(target, LangpackStore.ChangesOf(all)), catalog.Plural);
            issues.AddRange(invalid);
            if (issues.Count > 0) return Invalid("messages", "langpack.messages", issues);
            texts = clean;
        }

        var result = await store.UpdateAsync(code, name, baseCode, input.Enabled, texts is null ? null : catalog.Ordered(texts));
        if (result == LangpackUpdate.NotFound) return TypedResults.NotFound();
        if (result == LangpackUpdate.LastBuiltin)
            return TypedResults.Problem("langpack.last_builtin", statusCode: StatusCodes.Status409Conflict);
        all = await store.ListAsync();
        return TypedResults.Ok(AdminDto(all.First(p => p.Code == code), catalog, all));
    }

    private static async Task<Results<NoContent, NotFound, ProblemHttpResult>> Delete(string code, LangpackStore store)
    {
        store.Invalidate();
        if (await store.GetAsync(code) is not { } pack) return TypedResults.NotFound();
        if (pack.Builtin) return TypedResults.Problem("langpack.builtin", statusCode: StatusCodes.Status409Conflict);
        return await store.DeleteAsync(code) ? TypedResults.NoContent() : TypedResults.NotFound();
    }

    /// <summary>The pack as a file: its texts in catalog order, and what it is (code, name, base).</summary>
    private static async Task<Results<FileContentHttpResult, NotFound>> Export(string code, LangpackStore store, LangpackCatalog catalog)
    {
        store.Invalidate();
        if (await store.GetAsync(code) is not { } pack) return TypedResults.NotFound();
        var file = new JsonObject
        {
            ["format"] = LangpackFile.Format,
            ["version"] = 1,
            ["code"] = pack.Code,
            ["name"] = pack.Name,
            ["base"] = pack.Base,
            ["messages"] = LangpackRules.Unflatten(catalog.Ordered(pack.Texts)),
        };
        var bytes = Encoding.UTF8.GetBytes(file.ToJsonString(FileJson) + "\n");
        return TypedResults.File(bytes, "application/json", $"bytelog-langpack-{pack.Code}.json");
    }

    /// <summary>Reads a pack file into a pack (<see cref="LangpackFile.Plan"/>); applied only when asked.</summary>
    private static async Task<Results<Ok<LangpackImportDto>, NotFound, ValidationProblem>> Import(
        string code, LangpackImportInput input, LangpackStore store, LangpackCatalog catalog)
    {
        store.Invalidate();
        var all = await store.ListAsync();
        if (all.FirstOrDefault(p => p.Code == code) is not { } pack) return TypedResults.NotFound();
        if (!LangpackFile.TryRead(input.Content, out var raw, out var fileCode, out var issues))
            return Invalid("content", "langpack.import_format");
        var plan = LangpackFile.Plan(pack.Texts, raw, issues, catalog.Known, catalog.Reference(pack, LangpackStore.ChangesOf(all)), catalog.Plural);
        if (input.Apply) await store.UpdateAsync(code, null, null, null, catalog.Ordered(plan.Next));
        return TypedResults.Ok(new LangpackImportDto(plan.Added, plan.Changed, plan.Removed, plan.Unchanged,
            plan.Issues.Take(MaxIssuesListed).Select(i => new LangpackIssueDto(i.Key, i.Code)).ToList(), plan.Issues.Count, fileCode, input.Apply));
    }

    /// <summary>
    /// Suggestions for texts the pack lacks, from the admin's LLM (translating the reference texts
    /// into the pack's language). Nothing is saved: the editor fills its fields and the admin saves.
    /// A suggestion whose placeholders don't match is left out.
    /// </summary>
    private static async Task<IResult> Fill(string code, LangpackFillInput input, LangpackStore store, LangpackCatalog catalog,
        LlmSettingsStore llm, LangpackFiller filler, HttpContext ctx)
    {
        store.Invalidate();
        var all = await store.ListAsync();
        if (all.FirstOrDefault(p => p.Code == code) is not { } pack) return TypedResults.NotFound();
        if (pack.Builtin) return Invalid("keys", "langpack.fill_keys");   // nothing missing
        var settings = await llm.GetAsync();
        if (!settings.Configured || llm.Target(settings) is not { } target)
            return TypedResults.Problem("llm.not_configured", statusCode: StatusCodes.Status409Conflict);
        var keys = (input.Keys ?? []).Where(k => k is { Length: > 0 }).Select(LangpackRules.KeyOf).Distinct().ToList();
        if (keys.Count is 0 or > MaxFillKeys || keys.Any(k => !catalog.Known.Contains(k)))
            return Invalid("keys", "langpack.fill_keys");

        var reference = catalog.Reference(pack, LangpackStore.ChangesOf(all));
        var outcome = await filler.FillAsync(target, pack.Base, pack.Code, keys, reference, catalog.Plural, ctx.RequestAborted);
        if (outcome.Error is { } error)
            return TypedResults.Problem(error, statusCode: error == "llm.rate_limited" ? StatusCodes.Status429TooManyRequests : StatusCodes.Status502BadGateway);
        return TypedResults.Ok(new LangpackFillDto(
            outcome.Suggestions.Select(kv => new LangpackSuggestionDto(LangpackRules.PathOf(kv.Key), kv.Value)).ToList(),
            outcome.Rejected.Select(i => new LangpackIssueDto(i.Key, i.Code)).ToList()));
    }
}
