import { headers } from "next/headers";
import { lang } from "next/root-params";
import { DEFAULT_LOCALE, isLocale, type Locale } from "./config";
import { LOCALE_HEADER } from "./locale-header";
import { makeI18n, type I18n } from "./core";
import { MESSAGES } from "./messages";

/**
 * The page's language: the [lang] segment the proxy chose. Outside [lang] (the global 404 page, for
 * addresses no route claims) it is the one the proxy passed along in x-bytelog-locale.
 */
export async function getLocale(): Promise<Locale> {
  const l = await lang();
  if (isLocale(l)) return l;
  const fromProxy = (await headers()).get(LOCALE_HEADER);
  return isLocale(fromProxy) ? fromProxy : DEFAULT_LOCALE;
}

/** Messages and formatters for Server Components: `const { m, dateTime } = await getI18n()`. */
export async function getI18n(): Promise<I18n> {
  const locale = await getLocale();
  return makeI18n(locale, MESSAGES[locale]);
}
