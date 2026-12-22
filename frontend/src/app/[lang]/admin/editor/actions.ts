"use server";

import { updateTag } from "next/cache";
import { EDITOR_FEATURES_TAG } from "@/lib/extensions-server";
import { getAuthState } from "@/lib/session";

/** After the admin changes what editors may make: every editor offers it on its next render. */
export async function editorFeaturesChanged() {
  const { user } = await getAuthState();
  if (!user?.isAdmin) return;
  updateTag(EDITOR_FEATURES_TAG);
}
