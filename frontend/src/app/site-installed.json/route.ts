import { revalidateTag } from "next/cache";
import { setupState } from "@/lib/setup-gate";
import { SITE_TAG } from "@/lib/site";

/**
 * Called by the setup wizard once it has installed the site: drops the stand-in site settings
 * cached while the site was not installed, so the very next page shows the new site's name.
 * A route handler and not a Server Action: those post to the page's own address, /setup, which
 * stops existing the moment the site is installed. (The path has an extension, so the proxy, which
 * would send /setup to the 404 page, lets it through.) Anyone may call it once the site is
 * installed: all it costs is reading the site settings from the API once more.
 */
export async function POST() {
  if ((await setupState()) !== "installed") return new Response(null, { status: 409 });
  revalidateTag(SITE_TAG, { expire: 0 });
  return new Response(null, { status: 204 });
}
