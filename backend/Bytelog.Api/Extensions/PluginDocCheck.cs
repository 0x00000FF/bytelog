using System.Text.Json;
using System.Text.Json.Nodes;
using Bytelog.Api.Entries;

namespace Bytelog.Api.Extensions;

/// <summary>
/// A document's plugin blocks against the plugins installed (switched on or not): the block must be
/// one the plugin has, and its data must fit the block's schema. A block of a plugin that is not
/// installed passes: the post keeps it, and its fallback text shows. The schemas may take
/// <see cref="SchemaBudget.PerDocument"/> in all; a block checked once that is over fails.
/// </summary>
public static class PluginDocCheck
{
    /// <returns>An error code for the "body" field, or null when every plugin block checks out.</returns>
    public static async Task<string?> CheckAsync(ExtensionStore extensions, EntryDraft draft)
    {
        if (draft.DocPlugins is not { Count: > 0 } blocks) return null;
        var installed = await extensions.ListAsync();
        var budget = SchemaBudget.ForDocument();
        foreach (var b in blocks)
        {
            var plugin = installed.FirstOrDefault(e => e.Kind == ExtensionKinds.Plugin && e.Id == b.Plugin);
            if (plugin is null) continue;
            var block = plugin.Manifest.Blocks.FirstOrDefault(x => x.Name == b.Block);
            if (block is null) return $"doc.plugin_block|{b.Path}.block";
            if (await extensions.DataFitsAsync(plugin, block, b.Data.ToJsonString(), budget) != true || budget.Exhausted)
                return $"doc.plugin_data|{b.Path}.data";
        }
        return null;
    }
}

/// <summary>
/// Plugin blocks of a document as it is read (a post, a revision, a translation): a block whose
/// plugin is installed but which it no longer has, or whose data does not fit the block's schema now,
/// goes out marked <c>"stale": true</c> (the stored document is not touched) so that its data never
/// reaches the plugin. Blocks of plugins that are not installed are left as they are. A document with
/// no plugin block costs nothing; verdicts are remembered by plugin version, block and data hash.
/// </summary>
public static class PluginDocMarker
{
    private static readonly JsonSerializerOptions Compact = new()
    {
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    /// <summary>Whether a body may hold a plugin block (a cheap look before parsing).</summary>
    public static bool MayHavePlugins(string? body) =>
        body is not null && body.Contains("\"plugin\"", StringComparison.Ordinal);

    /// <summary>The document with its stale plugin blocks marked; the same string when nothing is.</summary>
    /// <param name="budget">Time for schema evaluations; a block whose check does not finish in it is marked too.</param>
    public static Task<string> MarkAsync(ExtensionStore extensions, string body, SchemaBudget budget) =>
        MarkAsync(body, extensions.ListAsync, (plugin, block, data) => extensions.DataFitsAsync(plugin, block, data, budget));

    /// <param name="installed">What is installed (asked only when the body has a plugin block).</param>
    /// <param name="fits">Whether data (JSON text) fits a block's schema; null when that could not be told in time.</param>
    public static async Task<string> MarkAsync(string body, Func<Task<IReadOnlyList<InstalledExtension>>> installedAsync,
        Func<InstalledExtension, PluginBlock, string, Task<bool?>> fits)
    {
        if (!MayHavePlugins(body)) return body;
        JsonObject? root;
        try
        {
            root = JsonNode.Parse(body, documentOptions: new JsonDocumentOptions { MaxDepth = 256 }) as JsonObject;
        }
        catch (JsonException)
        {
            return body;
        }
        if (root?["rows"] is not JsonArray rows) return body;

        IReadOnlyList<InstalledExtension>? installed = null;
        var changed = false;
        foreach (var row in rows)
        {
            if (row?["blocks"] is not JsonArray blocks) continue;
            foreach (var node in blocks)
            {
                if (node is not JsonObject b || b["type"] is not JsonValue t || !t.TryGetValue<string>(out var type) || type != "plugin") continue;
                var pluginId = b["plugin"] is JsonValue pv && pv.TryGetValue<string>(out var p) ? p : null;
                var blockName = b["block"] is JsonValue bv && bv.TryGetValue<string>(out var n) ? n : null;
                installed ??= await installedAsync();
                var plugin = installed.FirstOrDefault(e => e.Kind == ExtensionKinds.Plugin && e.Id == pluginId);
                if (plugin is null) continue;
                var block = plugin.Manifest.Blocks.FirstOrDefault(x => x.Name == blockName);
                var ok = block is not null && b["data"] is JsonObject data
                    && await fits(plugin, block, data.ToJsonString()) == true;
                if (ok) continue;
                b["stale"] = true;
                changed = true;
            }
        }
        return changed ? root.ToJsonString(Compact) : body;
    }
}
