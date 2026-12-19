import { connection } from "next/server";
import { getSite, siteIconUrl } from "@/lib/site";

/** Colours of the light palette (globals.css): the page background and the header. */
const BACKGROUND = "#fbfaf7";
const THEME = "#ffffff";

/** The web app manifest: the site's name and icons. */
export async function GET() {
  await connection();
  const site = await getSite();
  const manifest = {
    name: site.name,
    short_name: [...site.name].length > 12 ? [...site.name].slice(0, 12).join("") : site.name,
    ...(site.description ? { description: site.description } : {}),
    start_url: "/",
    scope: "/",
    display: "minimal-ui",
    background_color: BACKGROUND,
    theme_color: THEME,
    icons: [
      { src: siteIconUrl("icon-192.png", site.iconVersion), sizes: "192x192", type: "image/png", purpose: "any" },
      { src: siteIconUrl("icon-512.png", site.iconVersion), sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
  return new Response(JSON.stringify(manifest), {
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
