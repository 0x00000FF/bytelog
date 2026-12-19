/**
 * Language packs: the built-in ko/en/ja (TypeScript, the source of every key) and the admin's own,
 * stored by the API. A pack holds texts by key; whatever it lacks comes from its base pack, then
 * from Korean. Pure functions, shared by the server (rendering), the admin editor and the tests;
 * the API does the same in Langpacks/LangpackRules.cs.
 */

export const BUILTIN_LOCALES = ["ko", "en", "ja"] as const;
export type BuiltinLocale = (typeof BUILTIN_LOCALES)[number];
export const isBuiltinLocale = (v: unknown): v is BuiltinLocale => typeof v === "string" && (BUILTIN_LOCALES as readonly string[]).includes(v);

/** A pack as the site lists it (GET /api/langpacks). */
export interface PackInfo {
  code: string;
  /** The language's name in that language. */
  name: string;
  dir: "ltr" | "rtl";
  /** Where missing texts come from: a built-in pack. */
  base: BuiltinLocale;
  builtin: boolean;
}

/** The built-in packs, as listed when the API can't be reached. */
export const BUILTIN_PACKS: PackInfo[] = [
  { code: "ko", name: "한국어", dir: "ltr", base: "ko", builtin: true },
  { code: "en", name: "English", dir: "ltr", base: "en", builtin: true },
  { code: "ja", name: "日本語", dir: "ltr", base: "ja", builtin: true },
];

/** Nested texts, as in the TypeScript packs and the JSON files. */
export interface MessageTree { [key: string]: string | MessageTree | undefined }

/** A key: its path joined with U+001F, which no key segment contains ("errors" keys have dots). */
export const KEY_SEP = "\u001f";
export const keyOf = (path: readonly string[]) => path.join(KEY_SEP);
export const pathOf = (key: string) => key.split(KEY_SEP);

const PLURAL_FORMS = new Set(["zero", "one", "other"]);

/** Every text of a tree by key, in the tree's order. Anything but strings and objects is left out. */
export function flatten(tree: unknown, out = new Map<string, string>(), prefix: string[] = []): Map<string, string> {
  if (!tree || typeof tree !== "object" || Array.isArray(tree)) return out;
  for (const [k, v] of Object.entries(tree)) {
    if (typeof v === "string") out.set(keyOf([...prefix, k]), v);
    else if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, out, [...prefix, k]);
  }
  return out;
}

export function unflatten(texts: Iterable<[string, string]>): MessageTree {
  const root: MessageTree = {};
  for (const [key, value] of texts) {
    const path = pathOf(key);
    let node = root;
    for (const seg of path.slice(0, -1)) {
      const next = node[seg];
      if (next && typeof next === "object") node = next;
      else node = node[seg] = {};
    }
    node[path[path.length - 1]] = value;
  }
  return root;
}

/**
 * Keys of the plural messages ({ other, one?, zero? }) in any of `trees`. A pack's plural forms go
 * together: one language's "other" never sits next to another language's "one".
 */
export function pluralParents(trees: unknown[]): Set<string> {
  const forms = new Map<string, Set<string>>();
  for (const tree of trees) {
    for (const key of flatten(tree).keys()) {
      const i = key.lastIndexOf(KEY_SEP);
      const parent = i < 0 ? "" : key.slice(0, i);
      let set = forms.get(parent);
      if (!set) forms.set(parent, (set = new Set()));
      set.add(i < 0 ? key : key.slice(i + 1));
    }
  }
  const out = new Set<string>();
  for (const [parent, set] of forms) if (parent && set.has("other") && [...set].every((f) => PLURAL_FORMS.has(f))) out.add(parent);
  return out;
}

/** "a␟b␟one" → "a␟b" when that is a plural message; otherwise null. */
export function pluralParentOf(key: string, plural: ReadonlySet<string>): string | null {
  const i = key.lastIndexOf(KEY_SEP);
  if (i < 0 || !PLURAL_FORMS.has(key.slice(i + 1))) return null;
  const parent = key.slice(0, i);
  return plural.has(parent) ? parent : null;
}

/**
 * Layers of texts, the first one winning; a plural message comes whole from the first layer that
 * has any of its forms.
 */
export function mergeLayers(layers: ReadonlyMap<string, string>[], plural: ReadonlySet<string>): Map<string, string> {
  const out = new Map<string, string>();
  const done = new Set<string>();
  for (const layer of layers) {
    for (const key of layer.keys()) {
      if (out.has(key)) continue;
      const parent = pluralParentOf(key, plural);
      if (parent === null) {
        out.set(key, layer.get(key)!);
        continue;
      }
      if (done.has(parent)) continue;
      done.add(parent);
      for (const form of PLURAL_FORMS) {
        const v = layer.get(parent + KEY_SEP + form);
        if (v !== undefined) out.set(parent + KEY_SEP + form, v);
      }
    }
  }
  return out;
}

/** A built-in pack's texts with the admin's changes over them. */
export function overlay(texts: ReadonlyMap<string, string>, changes: ReadonlyMap<string, string>): Map<string, string> {
  const out = new Map(texts);
  for (const [k, v] of changes) out.set(k, v);
  return out;
}

/** What the API sends for a pack switched on (GET /api/langpacks/{code}). */
export interface PackTexts {
  code: string;
  builtin: boolean;
  /** The pack's own texts; for a built-in pack, the admin's changes. */
  messages: MessageTree;
  /** The built-in packs missing texts come from, in order, with the admin's changes. */
  fallbacks: { code: string; messages: MessageTree }[];
}

/**
 * Everything a page in this pack shows: its texts, then its base pack's, then Korean's. Built-in
 * packs are the shipped texts with the admin's changes over them. Korean as shipped comes last, so
 * no key is ever missing.
 */
export function composeMessages(pack: PackTexts, shipped: Record<BuiltinLocale, unknown>, plural: ReadonlySet<string>): MessageTree {
  const own = flatten(pack.messages);
  const layers = [pack.builtin && isBuiltinLocale(pack.code) ? overlay(flatten(shipped[pack.code]), own) : own];
  for (const f of pack.fallbacks) if (isBuiltinLocale(f.code)) layers.push(overlay(flatten(shipped[f.code]), flatten(f.messages)));
  layers.push(flatten(shipped.ko));
  return unflatten(mergeLayers(layers, plural));
}

/** What a key is checked against: its reference text, or for a plural form the reference lacks, the "other" form. */
export function referenceFor(key: string, reference: ReadonlyMap<string, string>, plural: ReadonlySet<string>): string | undefined {
  const r = reference.get(key);
  if (r !== undefined) return r;
  const parent = pluralParentOf(key, plural);
  return parent === null ? undefined : reference.get(parent + KEY_SEP + "other");
}

/** The `{name}` placeholders a text uses. */
export const placeholders = (text: string): Set<string> => new Set(Array.from(text.matchAll(/\{([A-Za-z0-9_]+)\}/g), (m) => m[1]));

/**
 * Whether a text has the same placeholders as its reference. A plural form may leave out (or add)
 * `{n}`: "1 reply" next to "{n} replies".
 */
export function placeholdersMatch(reference: string, value: string, pluralForm = false): boolean {
  const a = placeholders(reference);
  const b = placeholders(value);
  if (pluralForm) {
    a.delete("n");
    b.delete("n");
  }
  return a.size === b.size && [...a].every((p) => b.has(p));
}

/** What a text may not be: markup (texts are only ever shown as text) or longer than this. */
export const MAX_TEXT_LENGTH = 2000;
export const looksLikeMarkup = (text: string) => /<[A-Za-z!/?]/.test(text);

/** The built-in packs as the API's copy of them (Langpacks/builtin-messages.json). */
export function catalogJson(messages: Record<BuiltinLocale, unknown>): string {
  const packs = Object.fromEntries(BUILTIN_LOCALES.map((l) => [l, unflatten(flatten(messages[l]))]));
  return `${JSON.stringify(packs, null, 1)}\n`;
}
