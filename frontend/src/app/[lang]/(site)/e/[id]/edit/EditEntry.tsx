"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Composer, type ComposerInitial } from "@/components/Composer";
import { ProtectedContent, UnlockProvider } from "@/components/Protected";
import { referenceInputs } from "@/lib/entry-input";
import type { EntryPayload } from "@/lib/protected-crypto";
import { rewriteReplies } from "@/lib/rekey";
import type { Doc } from "@/lib/doc/schema";
import type { Entry, Protection } from "@/lib/types";

const parseDoc = (json: string): Doc | null => {
  try { return JSON.parse(json) as Doc; } catch { return null; }
};

/**
 * Edits a post or a reply. Encrypted content needs the password first. A reply in a protected
 * post's thread is encrypted with the post's key, so a still-plain reply there asks for the post's
 * password instead (`postProtection`).
 */
export function EditEntry({ entry, postProtection }: { entry: Entry; postProtection: Protection | null }) {
  const router = useRouter();
  const [unlocked, setUnlocked] = useState<{ payload: EntryPayload | null; password: string } | null>(null);
  const isRoot = entry.parentId === null;
  const lock = entry.protection ?? (isRoot ? null : postProtection);

  const done = (id: string) => {
    router.push(`/e/${id}`);
    router.refresh();
  };

  if (lock && !unlocked) {
    return (
      <UnlockProvider>
        <ProtectedContent protection={lock}
          onUnlocked={(payload, password) => setUnlocked({ payload: entry.protection ? payload : null, password })}>
          {() => null}
        </ProtectedContent>
      </UnlockProvider>
    );
  }

  const payload = unlocked?.payload ?? null;
  const language = { lang: entry.lang, translateTo: entry.translateTo };
  // A post written in the block editor: its document (JSON in the body, or in the protected payload).
  const docJson = payload ? (payload.format === "doc" ? payload.body : null) : entry.format === "doc" ? entry.body : null;
  const doc = docJson ? parseDoc(docJson) : null;
  const initial: ComposerInitial = payload
    ? {
        visibility: entry.visibility,
        category: entry.category?.slug ?? null,
        title: isRoot ? entry.title ?? "" : payload.title ?? "",
        body: payload.body,
        tags: entry.tags,
        references: payload.references,
        plainFiles: [],
        encryptedFiles: payload.files,
        password: unlocked!.password,
        protection: isRoot && entry.protection ? { salt: entry.protection.salt, iterations: entry.protection.iterations } : undefined,
        ...language,
        doc,
        publishAt: entry.publishAt,
      }
    : {
        visibility: entry.visibility,
        category: entry.category?.slug ?? null,
        title: entry.title ?? "",
        body: entry.body,
        tags: entry.tags,
        references: referenceInputs(entry),
        plainFiles: entry.files,
        encryptedFiles: [],
        ...language,
        doc,
        publishAt: entry.publishAt,
      };

  const threadKey = !isRoot && postProtection && unlocked
    ? { password: unlocked.password, salt: postProtection.salt, iterations: postProtection.iterations }
    : null;

  return (
    <Composer
      mode="edit"
      entryId={entry.id}
      isRoot={isRoot}
      initial={initial}
      threadKey={threadKey}
      rekey={isRoot ? (target) => rewriteReplies(entry.id, unlocked?.password ?? null, target) : undefined}
      onDone={done}
      onCancel={() => router.back()}
    />
  );
}
