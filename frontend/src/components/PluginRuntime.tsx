"use client";

import { createContext, useContext, useEffect } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { useI18n } from "@/i18n/client";
import { configurePlugins } from "@/lib/plugin-runtime";
import type { PluginInfo } from "@/lib/plugins";

const PluginsContext = createContext<PluginInfo[]>([]);

/** The editor plugins switched on (for the editor's insert menus). */
export const usePlugins = () => useContext(PluginsContext);

/**
 * The plugins switched on, for the page: their blocks show once their module loads (only when the
 * page has one), and the editor lists them. Their dialogs are the site's own.
 */
export function PluginRuntime({ plugins, children }: { plugins: PluginInfo[]; children: React.ReactNode }) {
  const { locale } = useI18n();
  const confirm = useConfirm();
  useEffect(() => {
    configurePlugins(plugins, locale, (message) => confirm({ message }));
  }, [plugins, locale, confirm]);
  return <PluginsContext.Provider value={plugins}>{children}</PluginsContext.Provider>;
}
