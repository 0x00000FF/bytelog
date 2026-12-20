import { intlLocale, type Locale } from "./config";
import { SITE_TIME_ZONE } from "@/lib/site-time";

/** A message with forms by count. `other` is required; English also gives `one`. */
export interface Plural {
  zero?: string;
  one?: string;
  other: string;
}

/** Builds a plural message; only languages that need more forms pass them. */
export const plural = (other: string, one?: string, zero?: string): Plural => ({ other, one, zero });

/** Fills `{name}` placeholders. Unknown placeholders are left as they are. */
export function fmt(template: string, vars: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

const pluralRules = new Map<Locale, Intl.PluralRules>();

/** Picks the form for `n` and fills `{n}` (plus any other vars). */
export function plur(locale: Locale, p: Plural, n: number, vars: Record<string, string | number> = {}): string {
  let rules = pluralRules.get(locale);
  if (!rules) pluralRules.set(locale, (rules = new Intl.PluralRules(intlLocale(locale))));
  const form = n === 0 && p.zero !== undefined ? p.zero : rules.select(n) === "one" && p.one !== undefined ? p.one : p.other;
  return fmt(form, { n: n.toLocaleString(intlLocale(locale)), ...vars });
}

// Fixed time zone so server and client render identical text (no hydration mismatch).
const dateTimeFormats = new Map<Locale, Intl.DateTimeFormat>();

export function formatDateTime(locale: Locale, iso: string): string {
  let f = dateTimeFormats.get(locale);
  if (!f) {
    f = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium", timeStyle: "short", timeZone: SITE_TIME_ZONE });
    dateTimeFormats.set(locale, f);
  }
  return f.format(new Date(iso));
}

export const formatNumber = (locale: Locale, n: number) => n.toLocaleString(intlLocale(locale));
