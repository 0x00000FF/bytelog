"use server";

import { updateTag } from "next/cache";
import { EDITOR_FEATURES_TAG, PLUGINS_TAG, THEME_TAG } from "@/lib/extensions-server";
import { getAuthState } from "@/lib/session";

/** After the admin changes a theme or a plugin: every page uses it on its next render. */
export async function extensionsChanged() {
  const { user } = await getAuthState();
  if (!user?.isAdmin) return;
  updateTag(THEME_TAG);
  updateTag(PLUGINS_TAG);
  updateTag(EDITOR_FEATURES_TAG);
}
