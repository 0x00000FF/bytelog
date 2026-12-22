/**
 * The site theme, as GET /api/theme gives it, turned into what the page carries: one <style> of
 * CSS variables and a few data- attributes on <html>. Pure (server, admin preview and tests share
 * it). Every value is checked again here against its type, so nothing but a colour, a length, a
 * word or a quoted string ever reaches the stylesheet, whatever the API answered.
 */

export type LightDark = { light: string; dark: string };
export const COLOR_TOKENS = ["bg", "surface", "text", "muted", "line", "accent", "accentSoft", "danger"] as const;
export const LENGTH_TOKENS = ["radius", "pageMax", "sidebar"] as const;
export type ColorToken = (typeof COLOR_TOKENS)[number];
export type LengthToken = (typeof LENGTH_TOKENS)[number];
export type Tokens = Record<ColorToken, LightDark> & Record<LengthToken, string>;

export const LAYOUT_SLOTS = {
  header: ["bar", "centered"],
  sidebar: ["right", "left", "none"],
  list: ["cards", "compact"],
} as const;
export type LayoutSlot = keyof typeof LAYOUT_SLOTS;
export type Layout = { [K in LayoutSlot]: (typeof LAYOUT_SLOTS)[K][number] };

export type ThemeVariable =
  | { name: string; type: "color"; value: LightDark }
  | { name: string; type: "length" | "enum" | "text"; value: string }
  | { name: string; type: "boolean"; value: boolean };

export interface SiteTheme {
  id: string;
  name: string;
  version: string;
  safeMode: boolean;
  tokens: Tokens;
  layout: Layout;
  variables: ThemeVariable[];
  /** The theme's stylesheet (same origin), or null. */
  style: string | null;
  /** Its Liquid templates by name (header, footer, card, entry, partials/…): addresses on this site. */
  templates: Record<string, string>;
  /** Its widgets' module (custom elements for its templates), with its SRI hash; or null. */
  script: string | null;
  scriptIntegrity: string | null;
}

/** ByteDefault: the values globals.css starts from. Also what the page uses when the API can't be reached. */
export const BYTE_DEFAULT: SiteTheme = {
  id: "bytedefault",
  name: "ByteDefault",
  version: "1.0.0",
  safeMode: false,
  tokens: {
    bg: { light: "#fbfaf7", dark: "#171614" },
    surface: { light: "#ffffff", dark: "#1f1e1b" },
    text: { light: "#1f1d1a", dark: "#ece8e1" },
    muted: { light: "#6f6a62", dark: "#a19b91" },
    line: { light: "#e6e1d8", dark: "#34312c" },
    accent: { light: "#8a4b2a", dark: "#e0a07a" },
    accentSoft: { light: "#f4e9e1", dark: "#3a2a20" },
    danger: { light: "#b3261e", dark: "#ff8a80" },
    radius: "8px",
    pageMax: "1500px",
    sidebar: "280px",
  },
  layout: { header: "bar", sidebar: "right", list: "cards" },
  variables: [],
  style: null,
  templates: {},
  script: null,
  scriptIntegrity: null,
};

export const COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
export const LENGTH_RE = /^(0|\d{1,4}(\.\d{1,3})?(px|rem|em|%|vw|vh|ch))$/;
const WORD_RE = /^[a-z0-9][a-z0-9-]{0,23}$/;
const NAME_RE = /^[a-z][a-zA-Z0-9]{0,31}$/;
const TEMPLATE_NAME_RE = /^(header|footer|card|entry|partials\/[a-z][a-z0-9-]{0,31})$/;
const TEMPLATE_URL_RE = /^\/api\/extensions\/theme\/[a-z][a-z0-9-]{1,39}\/[0-9A-Za-z.-]{1,40}\/templates\/[a-z0-9/-]{1,60}\.liquid$/;
const SCRIPT_RE = /^\/api\/extensions\/theme\/[a-z][a-z0-9-]{1,39}\/[0-9A-Za-z.-]{1,40}\/[a-z0-9][a-z0-9._/-]{0,99}\.js$/;
const SRI_RE = /^sha384-[A-Za-z0-9+/]{64}$/;
const STYLE_RE = /^\/api\/extensions\/theme\/[a-z][a-z0-9-]{1,39}\/[0-9A-Za-z.-]{1,40}\/[a-z0-9][a-z0-9._/-]{0,99}\.css$/;

const isColor = (v: unknown): v is string => typeof v === "string" && COLOR_RE.test(v);
const isLength = (v: unknown): v is string => typeof v === "string" && LENGTH_RE.test(v);
const pair = (v: unknown, fallback: LightDark): LightDark => {
  const o = (v ?? {}) as Partial<LightDark>;
  return { light: isColor(o.light) ? o.light : fallback.light, dark: isColor(o.dark) ? o.dark : isColor(o.light) ? o.light : fallback.dark };
};

/** camelCase → kebab-case, for CSS names and attributes. */
export const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** A CSS string literal: quotes, backslashes, newlines and anything that could close the rule escaped. */
export function cssString(text: string): string {
  return `"${[...text.slice(0, 200)].map((c) => (/[\w .,!?'()@#%+=/&~-]/u.test(c) || c.codePointAt(0)! > 0x7f ? c : `\\${c.codePointAt(0)!.toString(16)} `)).join("")}"`;
}

/** The API's answer, checked field by field; anything off falls back to ByteDefault's value. */
export function parseSiteTheme(raw: unknown): SiteTheme {
  if (!raw || typeof raw !== "object") return BYTE_DEFAULT;
  const x = raw as Record<string, unknown>;
  const t = (x.tokens ?? {}) as Record<string, unknown>;
  const tokens = { ...BYTE_DEFAULT.tokens };
  for (const k of COLOR_TOKENS) tokens[k] = pair(t[k], BYTE_DEFAULT.tokens[k]);
  for (const k of LENGTH_TOKENS) if (isLength(t[k])) tokens[k] = t[k] as string;
  const l = (x.layout ?? {}) as Record<string, unknown>;
  const layout = { ...BYTE_DEFAULT.layout } as Record<LayoutSlot, string>;
  for (const slot of Object.keys(LAYOUT_SLOTS) as LayoutSlot[]) {
    if ((LAYOUT_SLOTS[slot] as readonly string[]).includes(l[slot] as string)) layout[slot] = l[slot] as string;
  }
  const variables: ThemeVariable[] = [];
  for (const v of Array.isArray(x.variables) ? x.variables.slice(0, 40) : []) {
    if (!v || typeof v !== "object" || !NAME_RE.test(v.name)) continue;
    if (v.type === "color" && isColor(v.value?.light)) variables.push({ name: v.name, type: "color", value: pair(v.value, v.value) });
    else if (v.type === "length" && isLength(v.value)) variables.push({ name: v.name, type: "length", value: v.value });
    else if (v.type === "enum" && typeof v.value === "string" && WORD_RE.test(v.value)) variables.push({ name: v.name, type: "enum", value: v.value });
    else if (v.type === "text" && typeof v.value === "string") variables.push({ name: v.name, type: "text", value: v.value.slice(0, 200) });
    else if (v.type === "boolean" && typeof v.value === "boolean") variables.push({ name: v.name, type: "boolean", value: v.value });
  }
  const str = (v: unknown, fallback: string) => (typeof v === "string" && v.length <= 60 ? v : fallback);
  return {
    id: str(x.id, BYTE_DEFAULT.id),
    name: str(x.name, BYTE_DEFAULT.name),
    version: str(x.version, BYTE_DEFAULT.version),
    safeMode: x.safeMode === true,
    tokens: tokens as Tokens,
    layout: layout as Layout,
    variables,
    style: typeof x.style === "string" && STYLE_RE.test(x.style) && !x.style.includes("..") ? x.style : null,
    templates: templatesOf(x.templates),
    ...scriptOf(x.script, x.scriptIntegrity),
  };
}

function templatesOf(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [name, url] of Object.entries(v).slice(0, 24)) {
    if (TEMPLATE_NAME_RE.test(name) && typeof url === "string" && TEMPLATE_URL_RE.test(url) && !url.includes("..")) out[name] = url;
  }
  return out;
}

function scriptOf(url: unknown, integrity: unknown): { script: string | null; scriptIntegrity: string | null } {
  return typeof url === "string" && SCRIPT_RE.test(url) && !url.includes("..") && typeof integrity === "string" && SRI_RE.test(integrity)
    ? { script: url, scriptIntegrity: integrity } : { script: null, scriptIntegrity: null };
}

const TOKEN_VARS: Record<ColorToken | LengthToken, string> = {
  bg: "--bg", surface: "--surface", text: "--text", muted: "--muted", line: "--line", accent: "--accent",
  accentSoft: "--accent-soft", danger: "--danger", radius: "--radius", pageMax: "--page-max", sidebar: "--sidebar",
};

/**
 * The theme's CSS variables: the core tokens under their own names (every colour a light-dark()
 * pair, as globals.css has them) and the theme's own variables as --t-<name>. Colours and lengths
 * become values, text a quoted string; words and switches are attributes (see themeAttributes).
 */
export function themeCss(theme: SiteTheme): string {
  const decls: string[] = [];
  for (const k of COLOR_TOKENS) decls.push(`${TOKEN_VARS[k]}: light-dark(${theme.tokens[k].light}, ${theme.tokens[k].dark});`);
  for (const k of LENGTH_TOKENS) decls.push(`${TOKEN_VARS[k]}: ${theme.tokens[k]};`);
  for (const v of theme.variables) {
    const name = `--t-${kebab(v.name)}`;
    if (v.type === "color") decls.push(`${name}: light-dark(${v.value.light}, ${v.value.dark});`);
    else if (v.type === "length") decls.push(`${name}: ${v.value};`);
    else if (v.type === "text") decls.push(`${name}: ${cssString(v.value)};`);
  }
  return `:root { ${decls.join(" ")} }`;
}

/** data- attributes for <html>: the layout slots, and the theme's words and switches. */
export function themeAttributes(theme: SiteTheme): Record<string, string> {
  const out: Record<string, string> = { "data-site-theme": theme.id };
  for (const slot of Object.keys(LAYOUT_SLOTS) as LayoutSlot[]) out[`data-layout-${slot}`] = theme.layout[slot];
  for (const v of theme.variables) {
    if (v.type === "enum") out[`data-t-${kebab(v.name)}`] = v.value;
    else if (v.type === "boolean") out[`data-t-${kebab(v.name)}`] = v.value ? "true" : "false";
  }
  return out;
}
