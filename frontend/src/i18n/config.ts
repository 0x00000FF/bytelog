import { BUILTIN_LOCALES, BUILTIN_PACKS, isBuiltinLocale, type BuiltinLocale, type PackInfo } from "./packs";

export { BUILTIN_LOCALES, BUILTIN_PACKS, isBuiltinLocale, type BuiltinLocale, type PackInfo };

/**
 * A UI language: the code (BCP 47) of a language pack, built in (ko, en, ja) or the admin's own.
 * Content (posts, comments) is shown as written.
 */
export type Locale = string;
export const DEFAULT_LOCALE: BuiltinLocale = "ko";
/** Set by the language menu; read by the proxy before Accept-Language. */
export const LOCALE_COOKIE = "bytelog-lang";

/** Open Graph locales (og:locale) of the built-in packs; others use their code ("fr", "zh_Hant"). */
const OG_LOCALE: Record<BuiltinLocale, string> = { ko: "ko_KR", en: "en_US", ja: "ja_JP" };
export const ogLocale = (code: Locale) => (isBuiltinLocale(code) ? OG_LOCALE[code] : code.replaceAll("-", "_"));

/** BCP 47 tags for Intl (dates, numbers, plural rules): the built-in packs with their region, others as they are. */
const INTL_LOCALE: Record<BuiltinLocale, string> = { ko: "ko-KR", en: "en-US", ja: "ja-JP" };
export const intlLocale = (code: Locale) => (isBuiltinLocale(code) ? INTL_LOCALE[code] : code);

/** The pack with this code, whatever its case ("ZH-hant" finds zh-Hant). */
export function findPack(code: string | null | undefined, packs: readonly PackInfo[]): PackInfo | undefined {
  if (!code) return undefined;
  const lower = code.toLowerCase();
  return packs.find((p) => p.code.toLowerCase() === lower);
}

function maximized(tag: string): { language: string; script?: string } | null {
  try {
    const l = new Intl.Locale(tag).maximize();
    return { language: l.language, script: l.script };
  } catch {
    return null;
  }
}

/**
 * The pack for a language the browser asks for: the same code; else the same language and script
 * (zh-TW → zh-Hant, en-GB → en); else the same language.
 */
export function matchPack(tag: string, packs: readonly PackInfo[]): PackInfo | undefined {
  const exact = findPack(tag, packs);
  if (exact) return exact;
  const want = maximized(tag);
  if (want) {
    const same = packs.find((p) => {
      const have = maximized(p.code);
      return have?.language === want.language && have.script === want.script;
    });
    if (same) return same;
  }
  const lang = tag.toLowerCase().split("-")[0];
  return packs.find((p) => p.code.toLowerCase().split("-")[0] === lang);
}

/** Cookie first, then the browser's Accept-Language (by q-value), then `fallback`; only packs switched on. */
export function pickLocale(cookie: string | undefined, acceptLanguage: string | null,
  packs: readonly PackInfo[] = BUILTIN_PACKS, fallback: Locale = DEFAULT_LOCALE): Locale {
  const chosen = findPack(cookie, packs);
  if (chosen) return chosen.code;
  const ranked = (acceptLanguage ?? "")
    .split(",")
    .map((part, i) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      return { tag: tag.trim(), q: q ? Number(q.slice(2)) || 0 : 1, i };
    })
    .filter((x) => x.tag && x.tag !== "*" && x.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const { tag } of ranked) {
    const pack = matchPack(tag, packs);
    if (pack) return pack.code;
  }
  return findPack(fallback, packs)?.code ?? packs[0]?.code ?? DEFAULT_LOCALE;
}
