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
