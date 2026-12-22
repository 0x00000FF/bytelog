import type { PluginLabel } from "@/lib/plugins";

/** GET /api/admin/extensions and friends (Extensions/ in the API). */
export type ExtensionKind = "theme" | "plugin";

export interface Signature {
  status: "unsigned" | "valid" | "unknown_key" | "invalid";
  keyId: string | null;
  fingerprint: string | null;
  userIds: string[];
  trusted: boolean;
  signedAt: string | null;
}

export interface ExtensionInfo {
  kind: ExtensionKind;
  id: string;
  name: string;
  version: string;
  description?: string | null;
  author: { name: string; email?: string | null; url?: string | null };
  homepage?: string | null;
  license?: string | null;
  builtin: boolean;
  enabled: boolean;
  signature: Signature | null;
  installedAt: string | null;
  updatedAt: string | null;
  blocks: { name: string; label: PluginLabel }[];
  /** What the package brings: a stylesheet, code (plugins always), templates by name. */
  features?: { style: boolean; script: boolean; templates: string[] };
}

export interface TrustedKey { fingerprint: string; userIds: string[]; addedAt: string }

export interface ExtensionsState {
  safeMode: boolean;
  safeModeForced: boolean;
  themes: ExtensionInfo[];
  plugins: ExtensionInfo[];
  trustedKeys: TrustedKey[];
}

export interface Inspection {
  info: ExtensionInfo;
  files: { path: string; size: number }[];
  signature: Signature;
  existing: {
    version: string; enabled: boolean; signature?: Signature | null; features?: ExtensionInfo["features"];
    /** The new version is lower than the installed one. */
    downgrade?: boolean;
    /** Installing switches it off (a new signer, or code where there was none): it is turned on again by hand. */
    disables?: boolean;
  } | null;
}

/** A fingerprint in groups of four, as gpg shows it. */
export const groupFingerprint = (fp: string) => fp.replace(/(.{4})(?=.)/g, "$1 ");
