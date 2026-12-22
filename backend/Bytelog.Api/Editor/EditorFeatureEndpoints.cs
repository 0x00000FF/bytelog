using Bytelog.Api.Extensions;
using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Editor;

/// <summary>Feature keys per context (see <see cref="EditorContexts"/>).</summary>
public sealed record EditorContextsDto(IReadOnlyList<string> Post, IReadOnlyList<string> Comment, IReadOnlyList<string> Guestbook);

public sealed record EditorPluginDto(string Id, string Name, bool Enabled);

/// <param name="Builtin">Every built-in key, in display order.</param>
/// <param name="Plugins">Every installed plugin, switched on or not.</param>
/// <param name="PluginContexts">Each installed plugin's contexts.</param>
public sealed record EditorFeaturesDto(
    IReadOnlyList<string> Builtin, IReadOnlyList<EditorPluginDto> Plugins, EditorContextsDto Contexts,
    IReadOnlyDictionary<string, IReadOnlyList<string>> PluginContexts);

public sealed record EditorFeaturesInput(
    Dictionary<string, string[]?>? Contexts, Dictionary<string, string[]?>? PluginContexts);

/// <summary>
/// The editor's features per context: what the editors offer (public), and the admin's settings. The
/// server holds every stored document to them (<see cref="EditorDocCheck"/>).
/// </summary>
public static class EditorFeatureEndpoints
{
    public static void AddEditorFeatures(IServiceCollection services) => services.AddSingleton<EditorFeatureStore>();

    public static void MapEditorFeatureEndpoints(IEndpointRouteBuilder app, RouteGroupBuilder admin)
    {
        app.MapGet("/api/editor/features", Public).WithTags("Editor");
        admin.MapGet("/editor/features", Get);
        admin.MapPut("/editor/features", Put);
    }

    /// <summary>
    /// What may be used where, as keys: the built-in ones a context has, and <c>plugin:&lt;id&gt;</c> for each
    /// plugin switched on (and served, as /api/plugins lists them) that may go there. None in safe mode.
    /// </summary>
    private static async Task<Ok<EditorContextsDto>> Public(EditorFeatureStore store, ExtensionStore extensions, HttpContext ctx)
    {
        ctx.Response.Headers.CacheControl = "no-cache";
        var policy = await store.GetAsync();
        var plugins = await extensions.SafeModeAsync()
            ? []
            : (await extensions.ListAsync())
                .Where(e => e.Kind == ExtensionKinds.Plugin && e.Enabled && e.Manifest.Main is not null)
                .Select(e => e.Id)
                .ToList();
        IReadOnlyList<string> For(string context) =>
        [
            .. policy.BuiltinFor(context),
            .. plugins.Where(id => policy.PluginContexts(id).Contains(context)).Select(EditorFeatureKeys.Plugin),
        ];
        return TypedResults.Ok(new EditorContextsDto(For(EditorContexts.Post), For(EditorContexts.Comment), For(EditorContexts.Guestbook)));
    }

    private static async Task<Ok<EditorFeaturesDto>> Get(EditorFeatureStore store, ExtensionStore extensions) =>
        TypedResults.Ok(await DtoAsync(store, extensions));

    private static async Task<Results<Ok<EditorFeaturesDto>, ValidationProblem>> Put(
        EditorFeaturesInput input, EditorFeatureStore store, ExtensionStore extensions)
    {
        extensions.Invalidate();   // what is installed, as it is now
        var current = await store.StoredAsync();
        if (!EditorPolicy.TryApply(current, input.Contexts, input.PluginContexts, await store.InstalledPluginIdsAsync(),
                out var next, out var errors))
            return TypedResults.ValidationProblem(errors);
        await store.SaveAsync(next);
        return TypedResults.Ok(await DtoAsync(store, extensions));
    }

    private static async Task<EditorFeaturesDto> DtoAsync(EditorFeatureStore store, ExtensionStore extensions)
    {
        var policy = await store.GetAsync();
        var plugins = (await extensions.ListAsync()).Where(e => e.Kind == ExtensionKinds.Plugin).ToList();
        return new EditorFeaturesDto(
            EditorFeatureKeys.Builtin,
            plugins.Select(p => new EditorPluginDto(p.Id, p.Name, p.Enabled)).ToList(),
            new EditorContextsDto(policy.BuiltinFor(EditorContexts.Post), policy.BuiltinFor(EditorContexts.Comment),
                policy.BuiltinFor(EditorContexts.Guestbook)),
            plugins.ToDictionary(p => p.Id, p => policy.PluginContexts(p.Id), StringComparer.Ordinal));
    }
}
