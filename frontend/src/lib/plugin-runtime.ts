"use client";

import type { PluginBlockInfo, PluginInfo } from "./plugins";

/**
 * Runs editor plugins in the browser. A plugin is an ES module from this site
 * (/api/extensions/plugin/…), loaded with its SRI hash only when a page needs one of its blocks; it
 * defines the custom elements its manifest names (a view and an editor per block). The core puts
 * them in a shadow root, so the plugin's style.css stays inside and the server-rendered fallback
 * (the light DOM, which React owns) is never touched.
 *
 * What a plugin element gets, as properties, before it is connected:
 *   el.data     the block's data (a plain object); set again when it changes (undo, another view)
 *   el.bytelog  the host: { apiVersion: 1, plugin, block, locale, colorScheme(), ui: { confirm(message) } }
 * An editor element reports changes with
 *   el.dispatchEvent(new CustomEvent("bytelog-change", { detail: { data, fallback } }))
 * where `fallback` is the block's text (search, feeds, and what shows where the plugin can't run).
 */

export interface PluginHost {
  apiVersion: 1;
  plugin: string;
  block: string;
  locale: string;
  colorScheme: () => "light" | "dark";
  ui: { confirm: (message: string) => Promise<boolean> };
}

export type PluginElement = HTMLElement & { data?: Record<string, unknown>; bytelog?: PluginHost };

interface State {
  plugins: Map<string, PluginInfo>;
  locale: string;
  confirm: (message: string) => Promise<boolean>;
  loads: Map<string, Promise<boolean>>;
  ready: boolean;
  waiting: Set<() => void>;
}

const state: State = {
  plugins: new Map(), locale: "ko", confirm: async () => false, loads: new Map(), ready: false, waiting: new Set(),
};

/** Set by PluginRuntime (the page's list of plugins switched on, and the site's dialogs). */
export function configurePlugins(plugins: PluginInfo[], locale: string, confirm: (message: string) => Promise<boolean>) {
  state.plugins = new Map(plugins.map((p) => [p.id, p]));
  state.locale = locale;
  state.confirm = confirm;
  state.ready = true;
  for (const fn of [...state.waiting]) fn();
  state.waiting.clear();
  defineHostElement();
}

const whenReady = () => (state.ready ? Promise.resolve() : new Promise<void>((r) => state.waiting.add(r)));

export function pluginBlock(plugin: string, block: string): { plugin: PluginInfo; block: PluginBlockInfo } | null {
  const p = state.plugins.get(plugin);
  const b = p?.blocks.find((x) => x.name === block);
  return p && b ? { plugin: p, block: b } : null;
}

/** Loads a plugin's module once; false when it is not switched on or its file failed (hash, network). */
export function loadPlugin(id: string): Promise<boolean> {
  const info = state.plugins.get(id);
  if (!info) return Promise.resolve(false);
  let p = state.loads.get(id);
  if (!p) {
    p = new Promise<boolean>((resolve) => {
      const s = document.createElement("script");
      s.type = "module";
      s.src = info.main;
      s.integrity = info.integrity;
      s.dataset.plugin = id;
      s.onload = () => resolve(true);
      s.onerror = () => resolve(false);
      document.head.appendChild(s);
    });
    state.loads.set(id, p);
  }
  return p;
}

/** The server's limits on a block's data (64 KiB, 16 levels), checked again before plugin code sees it. */
function withinLimits(data: unknown): boolean {
  let json: string;
  try { json = JSON.stringify(data); } catch { return false; }
  if (json.length > 64 * 1024) return false;
  const depth = (v: unknown, d: number): boolean => {
    if (d > 16) return false;
    if (v && typeof v === "object") return Object.values(v).every((x) => depth(x, d + 1));
    return true;
  };
  return depth(data, 1);
}

function host(plugin: string, block: string): PluginHost {
  return {
    apiVersion: 1, plugin, block, locale: state.locale,
    colorScheme: () => {
      const forced = document.documentElement.dataset.theme;
      if (forced === "light" || forced === "dark") return forced;
      return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    },
    ui: { confirm: (message: string) => state.confirm(String(message).slice(0, 500)) },
  };
}

/**
 * Puts a plugin's element (view or editor) into `root`, after its module has loaded and defined
 * the tag. Null when the plugin can't run here; the caller keeps showing the fallback.
 */
export async function mountPluginElement(root: ShadowRoot, plugin: string, block: string, kind: "view" | "editor",
  data: Record<string, unknown>): Promise<PluginElement | null> {
  await whenReady();
  if (!withinLimits(data)) return null;
  const found = pluginBlock(plugin, block);
  if (!found || !(await loadPlugin(plugin))) return null;
  // Switched off (or safe mode) while it loaded: nothing more of it runs here.
  if (!pluginBlock(plugin, block)) return null;
  const tag = kind === "view" ? found.block.view : found.block.editor;
  // A module that never defines its tag leaves the fallback in place.
  const defined = await Promise.race([customElements.whenDefined(tag).then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 10_000))]);
  if (!defined) return null;
  const el = document.createElement(tag) as PluginElement;
  el.data = structuredClone(data);
  el.bytelog = host(plugin, block);
  const nodes: Node[] = [];
  if (found.plugin.style) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = found.plugin.style;
    if (found.plugin.styleIntegrity) link.integrity = found.plugin.styleIntegrity;
    nodes.push(link);
  }
  nodes.push(el);
  root.replaceChildren(...nodes);
  return el;
}

/**
 * <bytelog-plugin data-plugin data-block data-json>fallback</bytelog-plugin>, as posts render a
 * plugin block (components/doc/DocView): once the plugin runs, its view replaces the fallback on
 * screen through a shadow root.
 */
function defineHostElement() {
  if (customElements.get("bytelog-plugin")) return;
  customElements.define("bytelog-plugin", class extends HTMLElement {
    // A custom state, not an attribute: the element may upgrade before React hydrates its part of
    // the page, and an attribute React didn't render would not match. Style with :state(running).
    private internals = this.attachInternals();
    connectedCallback() {
      if (this.shadowRoot) return;
      const { plugin, block, json } = this.dataset;
      if (!plugin || !block) return;
      let data: Record<string, unknown>;
      try { data = JSON.parse(json ?? "{}"); } catch { return; }
      // A slot shows the fallback (the light DOM) until the plugin's view replaces it.
      const root = this.attachShadow({ mode: "open" });
      root.appendChild(document.createElement("slot"));
      void mountPluginElement(root, plugin, block, "view", data).then((el) => { if (el) this.internals.states.add("running"); });
    }
  });
}
