/**
 * Editor plugins as GET /api/plugins lists them (those switched on), checked field by field: a
 * plugin's files are only ever loaded from this site's /api/extensions/plugin/… with their hash.
 * Pure; the server loads the list (lib/extensions-server), the browser runs it (PluginRuntime).
 */

export type PluginLabel = string | Partial<Record<string, string>>;

export interface PluginBlockInfo {
  name: string;
  label: PluginLabel;
  /** Custom element tags the plugin defines: one shows the block, one edits it. */
  view: string;
  editor: string;
  initial: Record<string, unknown>;
}

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  main: string;
  integrity: string;
  style: string | null;
  styleIntegrity: string | null;
  blocks: PluginBlockInfo[];
}

export interface PluginList { safeMode: boolean; plugins: PluginInfo[] }

export const PLUGIN_ID_RE = /^[a-z][a-z0-9-]{1,39}$/;
export const BLOCK_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
const FILE_RE = /^\/api\/extensions\/plugin\/[a-z][a-z0-9-]{1,39}\/[0-9A-Za-z.-]{1,40}\/[a-z0-9][a-z0-9._/-]{0,99}$/;
const SRI_RE = /^sha384-[A-Za-z0-9+/]{64}$/;

const label = (v: unknown): PluginLabel => {
  if (typeof v === "string") return v.slice(0, 60);
  if (!v || typeof v !== "object") return "";
  const out: Record<string, string> = {};
  for (const [k, s] of Object.entries(v)) if (/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(k) && typeof s === "string") out[k] = s.slice(0, 60);
  return out;
};

/** A plugin's label in the page's language, else Korean, English, any. */
export function labelIn(l: PluginLabel, locale: string, fallback: string): string {
  if (typeof l === "string") return l || fallback;
  return l[locale] ?? l[locale.split("-")[0]] ?? l.ko ?? l.en ?? Object.values(l)[0] ?? fallback;
}

export function parsePluginList(raw: unknown): PluginList {
  const x = (raw ?? {}) as { safeMode?: unknown; plugins?: unknown };
  const plugins: PluginInfo[] = [];
  for (const p of Array.isArray(x.plugins) ? x.plugins : []) {
    if (!p || typeof p !== "object" || !PLUGIN_ID_RE.test(p.id)) continue;
    const file = (v: unknown) => (typeof v === "string" && FILE_RE.test(v) && !v.includes("..") && v.startsWith(`/api/extensions/plugin/${p.id}/`) ? v : null);
    const main = file(p.main);
    if (!main || typeof p.integrity !== "string" || !SRI_RE.test(p.integrity)) continue;
    const style = file(p.style);
    const tag = new RegExp(`^${p.id}-[a-z0-9-]{1,40}$`);
    const blocks: PluginBlockInfo[] = [];
    for (const b of Array.isArray(p.blocks) ? p.blocks : []) {
      if (!b || !BLOCK_NAME_RE.test(b.name) || !tag.test(b.view) || !tag.test(b.editor)) continue;
      blocks.push({
        name: b.name, label: label(b.label), view: b.view, editor: b.editor,
        initial: b.initial && typeof b.initial === "object" && !Array.isArray(b.initial) ? b.initial : {},
      });
    }
    plugins.push({
      id: p.id,
      name: typeof p.name === "string" ? p.name.slice(0, 60) : p.id,
      version: typeof p.version === "string" ? p.version.slice(0, 40) : "",
      main,
      integrity: p.integrity,
      style,
      styleIntegrity: style && typeof p.styleIntegrity === "string" && SRI_RE.test(p.styleIntegrity) ? p.styleIntegrity : null,
      blocks,
    });
  }
  return { safeMode: x.safeMode === true, plugins };
}
