/**
 * The language packs switched on, for the proxy (which picks each request's language from them).
 * Kept for a few seconds; a language cookie naming a pack not in the list asks again sooner, so a
 * pack just switched on can be chosen at once. When the API can't be reached, the last list it gave
 * is used, or the built-in packs.
 */
import { BUILTIN_PACKS, DEFAULT_LOCALE, type Locale, type PackInfo } from "@/i18n/config";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? "http://localhost:5080";
const TTL_MS = 5_000;
/** How soon an unknown cookie (or a failed fetch) may ask again. */
const RETRY_MS = 1_000;
const TIMEOUT_MS = 1_500;

export interface ProxyPacks {
  packs: PackInfo[];
  default: Locale;
}

const FALLBACK: ProxyPacks = { packs: BUILTIN_PACKS, default: DEFAULT_LOCALE };

let cached: { value: ProxyPacks; at: number } | null = null;
let askedAt = 0;
let inflight: Promise<ProxyPacks | null> | null = null;

/** Only what we expect: codes as the API makes them, a direction, a built-in base. */
function parse(x: unknown): ProxyPacks | null {
  if (!x || typeof x !== "object") return null;
  const { packs, default: fallback } = x as { packs?: unknown; default?: unknown };
  if (!Array.isArray(packs) || packs.length === 0 || typeof fallback !== "string") return null;
  const out: PackInfo[] = [];
  for (const p of packs) {
    if (!p || typeof p !== "object") return null;
    const { code, name, dir, base, builtin } = p as Record<string, unknown>;
    if (typeof code !== "string" || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(code) || code.length > 35) return null;
    if (typeof name !== "string" || (dir !== "ltr" && dir !== "rtl") || typeof base !== "string") return null;
    out.push({ code, name, dir, base: base as PackInfo["base"], builtin: builtin === true });
  }
  return { packs: out, default: fallback };
}

async function fetchPacks(): Promise<ProxyPacks | null> {
  try {
    const res = await fetch(`${API_INTERNAL_URL}/api/langpacks`, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.ok ? parse(await res.json()) : null;
  } catch {
    return null;
  }
}

/** @param wanted a code the request asks for (cookie, address); not in the cached list, the list is read again. */
export async function loadPacks(wanted?: string): Promise<ProxyPacks> {
  const now = Date.now();
  const lower = wanted?.toLowerCase();
  const known = !lower || !!cached?.value.packs.some((p) => p.code.toLowerCase() === lower);
  if (cached && now - cached.at < TTL_MS && known) return cached.value;
  if (now - askedAt < RETRY_MS) return cached?.value ?? FALLBACK;

  if (!inflight) {
    askedAt = now;
    inflight = fetchPacks().finally(() => { inflight = null; });
  }
  const fresh = await inflight;
  if (fresh) {
    cached = { value: fresh, at: Date.now() };
    return fresh;
  }
  return cached?.value ?? FALLBACK;
}
