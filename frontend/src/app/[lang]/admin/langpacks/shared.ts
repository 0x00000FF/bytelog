import type { BuiltinLocale, MessageTree } from "@/i18n/packs";

/** A pack as the admin list shows it (GET /api/admin/langpacks). */
export interface AdminPack {
  code: string;
  name: string;
  dir: "ltr" | "rtl";
  base: BuiltinLocale;
  builtin: boolean;
  enabled: boolean;
  /** Texts the pack has, of `total`. */
  filled: number;
  total: number;
  /** Texts the admin changed (built-in) or wrote (other packs). */
  changed: number;
  updatedAt: string;
}

export interface AdminPackList {
  packs: AdminPack[];
  /** An LLM is set up and on: the editor can fill empty texts. */
  llm: boolean;
}

export interface PackDetail {
  pack: AdminPack;
  messages: MessageTree;
  reference: MessageTree;
  plural: string[][];
  llm: boolean;
}

export interface PackIssue {
  key: string[];
  code: "unknown" | "placeholders" | "markup" | "too_long" | "type" | "missing";
}

export interface ImportReport {
  added: number;
  changed: number;
  removed: number;
  unchanged: number;
  issues: PackIssue[];
  issueCount: number;
  fileCode: string | null;
  applied: boolean;
}

export const ENDPOINT = "/api/admin/langpacks";
export const packUrl = (code: string) => `${ENDPOINT}/${encodeURIComponent(code)}`;

/** Whole percent, rounded down: 99.9% is not done. */
export const percent = (filled: number, total: number) => (total === 0 ? 1 : Math.floor((filled / total) * 100) / 100);

/** Starts the pack's file download (the API answers with an attachment). */
export function downloadPack(code: string) {
  const a = document.createElement("a");
  a.href = `${packUrl(code)}/export`;
  a.download = `bytelog-langpack-${code}.json`;
  document.body.append(a);
  a.click();
  a.remove();
}
