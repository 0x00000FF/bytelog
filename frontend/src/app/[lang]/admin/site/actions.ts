"use server";

import { updateTag } from "next/cache";
import { getAuthState } from "@/lib/session";
import { SITE_TAG } from "@/lib/site";

/** After the admin saves the site settings: the header and metadata pick them up on the next render. */
export async function siteSettingsSaved() {
  const { user } = await getAuthState();
  if (!user?.isAdmin) return;
  updateTag(SITE_TAG);
}
