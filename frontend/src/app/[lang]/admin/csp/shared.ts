"use client";

import { useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api-client";

export type Mode = "enforce" | "report";
export const MODES: Mode[] = ["enforce", "report"];
export const DIRECTIVES = ["script-src", "style-src", "img-src", "font-src", "connect-src", "media-src", "frame-src"] as const;
export type Directive = (typeof DIRECTIVES)[number];
export type Sources = Record<Directive, string[]>;

/** GET /api/admin/settings/csp */
export interface CspSettings {
  mode: Mode;
  sources: Partial<Sources>;
  policy: string;
  headers: { name: string; value: string }[];
}

export const SETTINGS = "/api/admin/settings/csp";
export const REPORTS = "/api/admin/csp/reports";

export const full = (x?: Partial<Sources>): Sources =>
  Object.fromEntries(DIRECTIVES.map((d) => [d, x?.[d] ?? []])) as Sources;
export const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
export const isDirective = (k: string): k is Directive => (DIRECTIVES as readonly string[]).includes(k);

/** The stored settings, loaded once per page. */
export function useCspSettings() {
  const [settings, setSettings] = useState<CspSettings | null>(null);
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    api<CspSettings>(SETTINGS).then(setSettings, () => setLoadError(true));
  }, []);
  return { settings, setSettings, loadError };
}

/** PUT the whole policy (mode and every directive's sources). */
export const saveCsp = (mode: Mode, sources: Sources) => api<CspSettings>(SETTINGS, { method: "PUT", json: { mode, sources } });

/** Field errors by directive (when the API names them), the rest as one message. */
export function splitErrors(err: unknown, errorOf: (code: string) => string): { fields: Record<string, string[]>; rest: string[] | null } {
  const fields = err instanceof ApiError ? err.problem.errors : undefined;
  if (!fields || !Object.keys(fields).some(isDirective)) return { fields: {}, rest: null };
  return {
    fields: Object.fromEntries(Object.entries(fields).filter(([k]) => isDirective(k)).map(([k, v]) => [k, v.map(errorOf)])),
    rest: Object.entries(fields).filter(([k]) => !isDirective(k)).flatMap(([, v]) => v.map(errorOf)),
  };
}
