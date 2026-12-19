import "server-only";
import type { Metadata } from "next";
import { LOCALES, OG_LOCALE, type Locale } from "@/i18n/config";

export const SITE_NAME = "bytelog";

/**
 * The public address of the site. Shared links (Open Graph, Twitter cards, canonical URLs) need
 * absolute URLs; set SITE_URL (e.g. https://blog.example.com) before `next build`.
 */
export const SITE_URL = new URL(process.env.SITE_URL ?? "http://localhost:3000");

/**
 * Open Graph fields every page shares. Next.js replaces `openGraph` as a whole per segment, so a
 * page that sets its own spreads these in.
 */
export function ogBase(locale: Locale): NonNullable<Metadata["openGraph"]> {
  return {
    siteName: SITE_NAME,
    locale: OG_LOCALE[locale],
    alternateLocale: LOCALES.filter((l) => l !== locale).map((l) => OG_LOCALE[l]),
  };
}

/** Plain text for a description: whitespace collapsed, cut at a word near `max`. */
export function summary(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
