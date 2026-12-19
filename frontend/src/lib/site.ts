import "server-only";
import type { Metadata } from "next";
import { cacheLife, cacheTag } from "next/cache";
import { ogLocale, type Locale } from "@/i18n/config";
import { getPacks } from "@/i18n/load";
import { API_INTERNAL_URL } from "./api-server";

/** What GET /api/site answers: the public part of the site settings. */
export interface SiteInfo {
  name: string;
  description: string;
  siteUrl: string | null;
  registrationOpen: boolean;
  postPolicy: "admins" | "members";
  /** New accounts must confirm an email address before posting or commenting. */
  requireEmailVerification?: boolean;
  /** Version of the admin's site icon; null while the built-in one is used. */
  iconVersion?: string | null;
}

/** The site icon's files, served by the API (see Settings/SiteIconImages.cs). */
export type SiteIconName = "icon-32.png" | "icon-192.png" | "icon-512.png" | "apple-touch-icon.png" | "favicon.ico";

/** Address of a site icon file; with the version it is cached for good, so a new icon gets a new address. */
export const siteIconUrl = (name: SiteIconName, version: string | null | undefined) =>
  `/api/site/icon/${name}${version ? `?v=${encodeURIComponent(version)}` : ""}`;

/** Used until the API answers (a build with the API down, or a server not installed yet). */
const FALLBACK: SiteInfo = { name: "bytelog", description: "", siteUrl: null, registrationOpen: false, postPolicy: "admins" };

/** Cache tag of the site settings; the admin's save expires it. */
export const SITE_TAG = "site";

/**
 * The site settings, the same for every visitor and language, so they are cached and land in the
 * static shell (header brand, root metadata). Saving the settings expires the "site" tag.
 */
export async function getSite(): Promise<SiteInfo> {
  "use cache";
  cacheTag(SITE_TAG);
  try {
    const res = await fetch(`${API_INTERNAL_URL}/api/site`);
    if (!res.ok) throw new Error(`API /api/site -> ${res.status}`);
    const site = (await res.json()) as SiteInfo;
    cacheLife("days");
    return site;
  } catch {
    // Briefly: right after the setup wizard installs the site, its name must show on the next page.
    cacheLife("seconds");
    return FALLBACK;
  }
}

/**
 * The public address of the site, used for absolute URLs in shared links (Open Graph, Twitter
 * cards, canonical URLs): the site URL from the settings, else SITE_URL (set before `next build`).
 */
export const SITE_URL = new URL(process.env.SITE_URL ?? "http://localhost:3000");

export async function siteUrl(): Promise<URL> {
  const { siteUrl } = await getSite();
  if (siteUrl) {
    try {
      return new URL(siteUrl);
    } catch {
      /* not a URL: fall back */
    }
  }
  return SITE_URL;
}

/**
 * Open Graph fields every page shares. Next.js replaces `openGraph` as a whole per segment, so a
 * page that sets its own spreads these in.
 */
export async function ogBase(locale: Locale): Promise<NonNullable<Metadata["openGraph"]>> {
  const [{ name }, { packs }] = await Promise.all([getSite(), getPacks()]);
  return {
    siteName: name,
    locale: ogLocale(locale),
    alternateLocale: packs.filter((p) => p.code !== locale).map((p) => ogLocale(p.code)),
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
