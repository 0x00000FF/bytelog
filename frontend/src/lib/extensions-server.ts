import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { API_INTERNAL_URL } from "./api-server";
import { BYTE_DEFAULT, parseSiteTheme, type SiteTheme } from "./theme-engine";
import { parsePluginList, type PluginList } from "./plugins";

/** Cache tags the admin's changes expire (app/[lang]/admin/extensions/actions.ts). */
export const THEME_TAG = "theme";
export const PLUGINS_TAG = "plugins";

/** Kept until the admin's next change, and read again every half minute for changes made elsewhere. */
const LIFE = { stale: 300, revalidate: 30, expire: 86400 };

/** The theme in use, the same for every visitor. ByteDefault when the API can't be reached. */
export async function getSiteTheme(): Promise<SiteTheme> {
  "use cache";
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

/** The plugins switched on. None when the API can't be reached. */
export async function getPlugins(): Promise<PluginList> {
  "use cache";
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
