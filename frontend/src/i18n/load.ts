import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { API_INTERNAL_URL } from "@/lib/api-server";
import { BUILTIN_PACKS, DEFAULT_LOCALE, isBuiltinLocale, type Locale, type PackInfo } from "./config";
import { MESSAGES, type Messages } from "./messages";
import { composeMessages, pluralParents, type PackTexts } from "./packs";

/** Cache tag of everything read from the language packs; saving a pack in the admin expires it. */
export const LANGPACK_TAG = "langpacks";

export interface PackList {
  packs: PackInfo[];
  /** The language pages fall back to (the first built-in pack switched on). */
  default: Locale;
}

/**
 * Kept until the admin's next save (which expires the tag), and read again in the background every
 * half minute for changes made elsewhere. Long enough on the client and in total to stay part of
 * the prerendered shell (a short-lived cache there would make every page block on it).
 */
const PACK_LIFE = { stale: 300, revalidate: 30, expire: 86400 };

const PLURAL = pluralParents([MESSAGES.ko, MESSAGES.en, MESSAGES.ja]);

/** When the API can't be reached: the built-in packs as shipped. */
const FALLBACK: PackList = { packs: BUILTIN_PACKS, default: DEFAULT_LOCALE };

/**
 * The packs switched on, for every visitor. Saving in the admin expires the tag at once; a change
 * made elsewhere (another server, the API directly) shows within a minute.
 */
export async function getPacks(): Promise<PackList> {
  "use cache";
  cacheTag(LANGPACK_TAG);
  try {
    const res = await fetch(`${API_INTERNAL_URL}/api/langpacks`);
    if (!res.ok) throw new Error(`API /api/langpacks -> ${res.status}`);
    const list = (await res.json()) as PackList;
    if (!Array.isArray(list.packs) || list.packs.length === 0) throw new Error("no packs");
    cacheLife(PACK_LIFE);
    return list;
  } catch {
    cacheLife("seconds");
    return FALLBACK;
  }
}

/**
 * Every text of a pack, missing ones filled from its base pack and then Korean. Server Components
 * (getI18n) and the I18nProvider both use this. A pack that is off or unknown gets the default.
 */
export async function getMessages(code: Locale): Promise<Messages> {
  "use cache";
  cacheTag(LANGPACK_TAG, `${LANGPACK_TAG}:${code}`);
  try {
    const res = await fetch(`${API_INTERNAL_URL}/api/langpacks/${encodeURIComponent(code)}`);
    if (!res.ok) throw new Error(`API /api/langpacks/${code} -> ${res.status}`);
    const pack = (await res.json()) as PackTexts;
    cacheLife(PACK_LIFE);
    return composeMessages(pack, MESSAGES, PLURAL) as unknown as Messages;
  } catch {
    cacheLife("seconds");
    return MESSAGES[isBuiltinLocale(code) ? code : DEFAULT_LOCALE];
  }
}
