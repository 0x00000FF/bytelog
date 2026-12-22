"use client";

import { createContext, useContext, useEffect, useMemo } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { useI18n } from "@/i18n/client";
import { configurePlugins } from "@/lib/plugin-runtime";
import type { PluginInfo } from "@/lib/plugins";
import { featureLists, DEFAULT_FEATURES, type EditorContext, type Features } from "@/lib/editor-features";

const PluginsContext = createContext<PluginInfo[]>([]);

/** The editor plugins switched on (for the editor's insert menus). */
export const usePlugins = () => useContext(PluginsContext);

const FeaturesContext = createContext<Record<EditorContext, string[]>>(featureLists(DEFAULT_FEATURES));

/** What an editor may make in a place (the admin's choice; lib/editor-features). */
export function useEditorFeatures(context: EditorContext): Features {
  const lists = useContext(FeaturesContext);
  const list = lists[context];
  return useMemo(() => new Set(list), [list]);
}

/**
 * The plugins switched on, for the page: their blocks show once their module loads (only when the
 * page has one), and the editor lists them. Their dialogs are the site's own.
 */
export function PluginRuntime({ plugins, features, children }: {
  plugins: PluginInfo[]; features: Record<EditorContext, string[]>; children: React.ReactNode;
}) {
  const { locale } = useI18n();
  const confirm = useConfirm();
  useEffect(() => {
    configurePlugins(plugins, locale, (message) => confirm({ message }));
  }, [plugins, locale, confirm]);
  return (
    <PluginsContext.Provider value={plugins}>
      <FeaturesContext.Provider value={features}>{children}</FeaturesContext.Provider>
    </PluginsContext.Provider>
  );
}
