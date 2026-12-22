import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { cache } from "react";
import { API_INTERNAL_URL } from "./api-server";
import { BYTE_DEFAULT, parseSiteTheme, type SiteTheme } from "./theme-engine";
import { parsePluginList, type PluginList } from "./plugins";
import { DEFAULT_FEATURES, featureLists, parseFeatures, type EditorContext } from "./editor-features";

/** Cache tags the admin's changes expire (app/[lang]/admin/extensions/actions.ts). */
export const THEME_TAG = "theme";
export const PLUGINS_TAG = "plugins";
export const EDITOR_FEATURES_TAG = "editor-features";

/** Kept until the admin's next change, and read again every half minute for changes made elsewhere. */
const LIFE = { stale: 300, revalidate: 30, expire: 86400 };

/**
 * Safe mode and the extensions' generation, asked every request (once; the API answers from
 * memory): the cached theme, plugins and editor features below are keyed by the generation, so any
 * change — the admin's, one made straight through the API, safe mode forced by configuration —
 * shows on the next page, and safe mode never waits for a cache.
 */
export const getExtensionsState = cache(async (): Promise<{ safeMode: boolean; generation: string }> => {
  try {
    const res = await fetch(`${API_INTERNAL_URL}/api/extensions/state`, { cache: "no-store" });
    if (!res.ok) throw new Error(`API /api/extensions/state -> ${res.status}`);
    const x = (await res.json()) as { safeMode?: unknown; generation?: unknown };
    return { safeMode: x.safeMode === true, generation: typeof x.generation === "string" ? x.generation.slice(0, 100) : "" };
  } catch {
    return { safeMode: false, generation: "" };
  }
});

/** The theme in use, the same for every visitor. ByteDefault in safe mode or when the API can't be reached. */
export async function getSiteTheme(): Promise<SiteTheme> {
  const { safeMode, generation } = await getExtensionsState();
  return safeMode ? BYTE_DEFAULT : themeOf(generation);
}

async function themeOf(generation: string): Promise<SiteTheme> {
  "use cache";
  void generation;
  cacheTag(THEME_TAG);
  try {
    const res = await fetch(`${API_INTERNAL_URL}/api/theme`);
    if (!res.ok) throw new Error(`API /api/theme -> ${res.status}`);
    const theme = parseSiteTheme(await res.json());
    cacheLife(LIFE);
    return theme;
  } catch {
    cacheLife("seconds");
    return BYTE_DEFAULT;
  }
}

/** The plugins switched on. None in safe mode or when the API can't be reached. */
export async function getPlugins(): Promise<PluginList> {
  const { safeMode, generation } = await getExtensionsState();
  return safeMode ? { safeMode: true, plugins: [] } : pluginsOf(generation);
}

async function pluginsOf(generation: string): Promise<PluginList> {
  "use cache";
  void generation;
  cacheTag(PLUGINS_TAG);
  try {
    const res = await fetch(`${API_INTERNAL_URL}/api/plugins`);
    if (!res.ok) throw new Error(`API /api/plugins -> ${res.status}`);
    const list = parsePluginList(await res.json());
    cacheLife(LIFE);
    return list;
  } catch {
    cacheLife("seconds");
    return { safeMode: false, plugins: [] };
  }
}

/**
 * What editors may make in posts, comments and the guestbook (lists, to pass to the client). Plugins
 * switched off or removed are not in them; the server's defaults when the API can't be reached.
 */
export async function getEditorFeatures(): Promise<Record<EditorContext, string[]>> {
  const { safeMode, generation } = await getExtensionsState();
  const lists = await featuresOf(generation);
  if (!safeMode) return lists;
  const noPlugins = (l: string[]) => l.filter((k) => !k.startsWith("plugin:"));
  return { post: noPlugins(lists.post), comment: noPlugins(lists.comment), guestbook: noPlugins(lists.guestbook) };
}

async function featuresOf(generation: string): Promise<Record<EditorContext, string[]>> {
  "use cache";
  void generation;
  cacheTag(EDITOR_FEATURES_TAG, PLUGINS_TAG);
  try {
    const res = await fetch(`${API_INTERNAL_URL}/api/editor/features`);
    if (!res.ok) throw new Error(`API /api/editor/features -> ${res.status}`);
    const lists = featureLists(parseFeatures(await res.json()));
    cacheLife(LIFE);
    return lists;
  } catch {
    cacheLife("seconds");
    return featureLists(DEFAULT_FEATURES);
  }
}
