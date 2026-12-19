"use server";

import { updateTag } from "next/cache";
import { setupState } from "@/lib/setup-gate";
import { SITE_TAG } from "@/lib/site";

/**
 * While the site is not installed, forgets the site settings cached from an earlier install (the
 * header would show its name); until the new install answers, the placeholder is kept only for seconds.
 */
export async function forgetSite() {
  if ((await setupState()) !== "setup") return false;
  updateTag(SITE_TAG);
  return true;
}
