import { lang } from "next/root-params";
import { DEFAULT_LOCALE, isLocale, type Locale } from "./config";
import { makeI18n, type I18n } from "./core";
import { MESSAGES } from "./messages";

/** The page's language: the [lang] segment the proxy chose. */
export async function getLocale(): Promise<Locale> {
  const l = await lang();
  return isLocale(l) ? l : DEFAULT_LOCALE;
}

/** Messages and formatters for Server Components: `const { m, dateTime } = await getI18n()`. */
export async function getI18n(): Promise<I18n> {
  const locale = await getLocale();
  return makeI18n(locale, MESSAGES[locale]);
}
