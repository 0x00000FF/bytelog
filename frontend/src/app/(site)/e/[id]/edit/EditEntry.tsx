"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Composer, type ComposerInitial } from "@/components/Composer";
import { ProtectedContent, UnlockProvider } from "@/components/Protected";
import type { EntryPayload } from "@/lib/protected-crypto";
import type { Entry, ReferenceInput } from "@/lib/types";

export function EditEntry({ entry, protectedThread }: { entry: Entry; protectedThread: boolean }) {
  const router = useRouter();
  const [unlocked, setUnlocked] = useState<{ payload: EntryPayload; password: string } | null>(null);
  const isRoot = entry.parentId === null;

  const done = (id: string) => {
    router.push(`/e/${id}`);
    router.refresh();
  };

  if (entry.protection && !unlocked) {
    // Editing needs the plaintext, which only the password can give back.
    return (
      <UnlockProvider>
        <ProtectedContent protection={entry.protection} onUnlocked={(payload, password) => setUnlocked({ payload, password })}>
          {() => null}
        </ProtectedContent>
      </UnlockProvider>
    );
  }

  const initial: ComposerInitial = unlocked
    ? {
        visibility: entry.visibility,
        category: entry.category?.slug ?? null,
        title: isRoot ? entry.title ?? "" : unlocked.payload.title ?? "",
        body: unlocked.payload.body,
        tags: entry.tags,
        references: unlocked.payload.references,
        plainFiles: [],
        encryptedFiles: unlocked.payload.files,
        password: unlocked.password,
      }
    : {
        visibility: entry.visibility,
        category: entry.category?.slug ?? null,
        title: entry.title ?? "",
        body: entry.body,
        tags: entry.tags,
        // A reference to an entry the author can no longer see cannot be kept.
        references: entry.references.flatMap((r): ReferenceInput[] => {
          if (r.kind === "entry") return r.entryId ? [{ kind: "entry", entryId: r.entryId, label: r.label ?? undefined }] : [];
          const { kind, authors, title, date, publisher, volume, issue, pageStart, pageEnd, doi, url } = r;
          return [{ kind, authors, title, date, publisher, volume, issue, pageStart, pageEnd, doi, url }];
        }),
        plainFiles: entry.files,
        encryptedFiles: [],
      };

  return (
    <Composer
      mode="edit"
      entryId={entry.id}
      isRoot={isRoot}
      initial={initial}
      protectedThread={protectedThread}
      onDone={done}
      onCancel={() => router.back()}
    />
  );
}
