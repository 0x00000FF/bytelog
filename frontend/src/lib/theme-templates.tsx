import "server-only";
import { randomBytes } from "node:crypto";
import { cacheLife } from "next/cache";
import type { Liquid, Template } from "liquidjs";
import { makeLiquid } from "./liquid-engine";
import { API_INTERNAL_URL } from "./api-server";
import Link from "next/link";
import { ThemeSlot } from "@/components/ThemeSlots";
import { htmlToReact } from "./template-html";
import type { SiteTheme } from "./theme-engine";

/**
 * Theme templates (Liquid, server only). A theme may replace the markup of four regions: header,
 * footer, card (a post in a list) and entry (a post's page). The core hands each a fixed context of
 * values it already checked and is allowed to show (never more than the page itself shows), and
 * keeps its own parts as slots ({% slot "body" %}) it draws itself: forms, permissions, protected
 * posts. A region a template leaves a required slot out of gets it appended, so a theme can move the
 * core's controls but never drop them.
 *
 * Safety: no file system (the theme's own templates only), objects' own properties only, every
 * {{ output }} escaped, limits on parse size, render time and memory, unknown filters refused; the
 * output then goes through the allowlist in template-html. A template that fails is logged and the
 * region falls back to the core's own markup.
 *
 * Speed: sources are fetched once per theme version (their addresses never change), parsed once per
 * process and kept; rendering is synchronous. A theme without templates costs nothing.
 */

export type Region = "header" | "footer" | "card" | "entry";

export interface RegionSpec {
  /** Slots the region has. */
  slots: readonly string[];
  /** Groups of slots of which at least one must appear (else the first is appended). */
  required: readonly (readonly string[])[];
}

export const REGIONS: Record<Region, RegionSpec> = {
  header: { slots: ["brand", "language", "theme", "search", "nav"], required: [["nav"], ["search"], ["language"], ["theme"]] },
  footer: { slots: [], required: [] },
  card: { slots: ["badges", "thumb", "translated", "category", "tags", "replies", "author"], required: [["badges"]] },
  entry: {
    slots: ["title", "meta", "badges", "translations", "body", "tags", "actions", "author", "category"],
    required: [["body"], ["actions"], ["badges", "meta"], ["translations"]],
  },
};

const MAX_TEMPLATE_BYTES = 64 * 1024;
const TEMPLATE_NAME = /^(header|footer|card|entry|partials\/[a-z][a-z0-9-]{0,31})$/;
const TEMPLATE_URL = /^\/api\/extensions\/theme\/[a-z][a-z0-9-]{1,39}\/[0-9A-Za-z.-]{1,40}\/templates\/[a-z0-9/-]{1,60}\.liquid$/;

/** Marks the template engine's slot markers (generated per process; printed text can't contain it). */
const SLOT_KEY = randomBytes(12).toString("hex");

/** The theme's template sources, fetched once per version (immutable addresses). */
async function templateSources(templates: Record<string, string>): Promise<Record<string, string>> {
  "use cache";
  cacheLife("max");
  const out: Record<string, string> = {};
  await Promise.all(Object.entries(templates).slice(0, 24).map(async ([name, url]) => {
    if (!TEMPLATE_NAME.test(name) || !TEMPLATE_URL.test(url) || url.includes("..")) return;
    const res = await fetch(`${API_INTERNAL_URL}${url}`);
    if (!res.ok) throw new Error(`theme template ${name} -> ${res.status}`);
    const text = await res.text();
    if (Buffer.byteLength(text) <= MAX_TEMPLATE_BYTES) out[name] = text;
  }));
  return out;
}

interface Engine { liquid: Liquid; parsed: Map<string, Template[] | null> }
const engines = new Map<string, Engine>();

function engineFor(key: string, sources: Record<string, string>): Engine {
  let e = engines.get(key);
  if (e) return e;
  const liquid = makeLiquid(sources, SLOT_KEY);
  e = { liquid, parsed: new Map() };
  // A handful of theme versions at most (the one in use, maybe the previous one for a moment).
  if (engines.size >= 4) engines.delete(engines.keys().next().value!);
  engines.set(key, e);
  return e;
}

function parsed(e: Engine, name: string, source: string): Template[] | null {
  if (e.parsed.has(name)) return e.parsed.get(name)!;
  let t: Template[] | null = null;
  try { t = e.liquid.parse(source, name); } catch (err) { console.error(`theme template ${name}: ${(err as Error).message.split("\n")[0]}`); }
  e.parsed.set(name, t);
  return t;
}

/**
 * Prepares a region's template (sources fetched and parsed once): a synchronous renderer, or null
 * when the theme has none for it or it doesn't parse. The renderer gives null when a render fails.
 * Its result holds <ThemeSlot>s: render it inside <ThemeSlots slots={…}>.
 */
export async function regionRenderer(theme: SiteTheme, region: Region):
  Promise<((context: Record<string, unknown>) => React.ReactNode | null) | null> {
  const urls = theme.templates;
  if (!urls[region]) return null;
  let sources: Record<string, string>;
  try { sources = await templateSources(urls); } catch (err) { console.error((err as Error).message); return null; }
  const source = sources[region];
  if (source === undefined) return null;
  const e = engineFor(`${theme.id}@${theme.version}`, sources);
  const t = parsed(e, region, source);
  if (!t) return null;
  const spec = REGIONS[region];
  const vars = themeVars(theme);
  return function renderTemplate(context) {
    let html: string;
    try {
      html = e.liquid.renderSync(t, { ...context, theme: vars });
    } catch (err) {
      console.error(`theme template ${region}: ${(err as Error).message.split("\n")[0]}`);
      return null;
    }
    const { nodes, slotsUsed } = htmlToReact(html, { themeId: theme.id, slotKey: SLOT_KEY, slots: spec.slots, Slot: ThemeSlot, Link });
    for (const group of spec.required) {
      if (!group.some((s) => slotsUsed.has(s))) nodes.push(<ThemeSlot key={`req-${group[0]}`} name={group[0]} />);
    }
    return <>{nodes}</>;
  };
}

/** A region drawn by the theme's template, or null to draw the core's own. */
export async function renderRegion(theme: SiteTheme, region: Region, context: Record<string, unknown>): Promise<React.ReactNode | null> {
  const render = await regionRenderer(theme, region);
  return render ? render(context) : null;
}

/** The theme's variables, as templates read them ({{ theme.vars.footerText }}). */
function themeVars(theme: SiteTheme) {
  const vars: Record<string, unknown> = {};
  for (const v of theme.variables) vars[v.name] = v.value;
  return { id: theme.id, name: theme.name, version: theme.version, layout: { ...theme.layout }, vars };
}
