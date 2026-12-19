import { headers } from "next/headers";
import { lang } from "next/root-params";
import { findPack, type Locale, type PackInfo } from "./config";
import { LOCALE_HEADER } from "./locale-header";
import { makeI18n, type I18n } from "./core";
import { getMessages, getPacks } from "./load";

/**
 * The page's language: the [lang] segment the proxy chose. Outside [lang] (the global 404 page, for
 * addresses no route claims) it is the one the proxy passed along in x-bytelog-locale. A pack that
 * was switched off a moment ago (the proxy caches the list briefly) gives the default language.
 */
export async function getLocale(): Promise<Locale> {
  return (await getPack()).code;
}

/** The page's language pack (code, name, writing direction). */
export async function getPack(): Promise<PackInfo> {
  const [l, { packs, default: fallback }] = await Promise.all([lang(), getPacks()]);
  const fromParam = findPack(l, packs);
  if (fromParam) return fromParam;
  const fromProxy = l ? undefined : findPack((await headers()).get(LOCALE_HEADER), packs);
  return fromProxy ?? findPack(fallback, packs) ?? packs[0];
}

/** Messages and formatters for Server Components: `const { m, dateTime } = await getI18n()`. */
export async function getI18n(): Promise<I18n> {
  const locale = await getLocale();
  return makeI18n(locale, await getMessages(locale));
}
