"use client";

import { api } from "./api-client";
import type { EncryptedFileRef, Sealed } from "./protected-crypto";
import type { Locale } from "@/i18n/config";
import type { FileInfo, Visibility } from "./types";
import type { ReferenceRow } from "./reference-rows";
import type { Doc } from "./doc/schema";

/** Composer state as stored in a draft. Passwords are never part of it. */
export interface ComposerState {
  v: 1;
  visibility: Visibility;
  category: string;
  title: string;
  body: string;
  tags: string[];
  refs: ReferenceRow[];
  plainFiles: FileInfo[];
  encryptedFiles: EncryptedFileRef[];
  /** Posts: the language written in and the languages to translate into (absent in older drafts). */
  lang?: Locale;
  translateTo?: Locale[];
  /** Posts written in the block editor: the document (body, refs and files then stay empty). */
  format?: "doc";
  doc?: Doc;
  /** Posts: scheduled to go public then (ISO time; saved as private until then). */
  publishAt?: string;
}

export interface DraftSummary {
  id: string;
  target: string;
  title: string | null;
  sealed: boolean;
  updatedAt: string;
}

export interface Draft extends DraftSummary {
  data: ComposerState | Sealed;
}

export const draftTarget = (mode: "create" | "edit", entryId?: string, parentId?: string) =>
  mode === "edit" ? `edit:${entryId}` : parentId ? `reply:${parentId}` : "new";

export const findDraft = async (target: string) =>
  (await api<DraftSummary[]>(`/api/drafts?${new URLSearchParams({ target })}`))[0] ?? null;

export const loadDraft = (id: string) => api<Draft>(`/api/drafts/${id}`);

export async function storeDraft(id: string | null, target: string, title: string, sealed: boolean, data: unknown) {
  const json = { target, title, sealed, data };
  return id
    ? api<DraftSummary>(`/api/drafts/${id}`, { method: "PUT", json })
    : api<DraftSummary>("/api/drafts", { method: "POST", json });
}

export const deleteDraft = (id: string) => api(`/api/drafts/${id}`, { method: "DELETE" });
