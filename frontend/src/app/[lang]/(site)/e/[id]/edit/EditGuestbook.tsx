"use client";

import { useRouter } from "next/navigation";
import { GuestbookComposer } from "@/components/GuestbookComposer";
import { parseDoc } from "@/lib/doc/parse";
import type { Entry } from "@/lib/types";

/** Edits a guestbook entry or a reply in one, in the guestbook's editor. */
export function EditGuestbook({ entry }: { entry: Entry }) {
  const router = useRouter();
  return (
    <GuestbookComposer
      mode="edit"
      entryId={entry.id}
      initial={{ visibility: entry.visibility === "private" ? "private" : "public", doc: parseDoc(entry.body) }}
      onDone={(id) => { router.push(`/e/${id}`); router.refresh(); }}
      onCancel={() => router.back()}
    />
  );
}
