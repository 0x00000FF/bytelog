"use server";

import { updateTag } from "next/cache";
import { LANGPACK_TAG } from "@/i18n/load";
import { getAuthState } from "@/lib/session";

/** After the admin changes a language pack: pages and the language menu use it on their next render. */
export async function langpacksChanged() {
  const { user } = await getAuthState();
  if (!user?.isAdmin) return;
  updateTag(LANGPACK_TAG);
}
