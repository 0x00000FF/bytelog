"use client";

import { useI18n } from "@/i18n/client";
import { INTL_LOCALE, type Locale } from "@/i18n/config";

/** 🇺🇸 from "US"; null for anything that isn't two letters. */
export function flagEmoji(code: string | null | undefined): string | null {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return null;
  return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0)));
}

const regionNames = new Map<Locale, Intl.DisplayNames>();

/** The country's name in the page's language, or `fallback`. */
export function countryName(locale: Locale, code: string | null | undefined, fallback?: string | null): string | null {
  if (!code) return fallback ?? null;
  let names = regionNames.get(locale);
  if (!names) regionNames.set(locale, (names = new Intl.DisplayNames(INTL_LOCALE[locale], { type: "region" })));
  try {
    return names.of(code.toUpperCase()) ?? fallback ?? code;
  } catch {
    return fallback ?? code;
  }
}

/** "🇺🇸 Mountain View" (the country's name when there's no city); "—" when nothing is known. */
export function Place({ countryCode, city }: { countryCode: string | null; city: string | null }) {
  const { locale } = useI18n();
  const country = countryName(locale, countryCode);
  if (!country && !city) return <>—</>;
  const flag = flagEmoji(countryCode);
  return (
    <span className="login-place" title={country ?? undefined}>
      {flag && <span className="flag" aria-hidden>{flag} </span>}
      {city ?? country}
    </span>
  );
}
