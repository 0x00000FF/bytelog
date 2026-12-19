"use client";

import { createContext, useContext } from "react";
import { NO_EMBEDS, type EmbedPolicy } from "@/lib/doc/embeds";

const Ctx = createContext<EmbedPolicy>(NO_EMBEDS);

/** Hands the server's reading of the CSP to documents rendered in the browser (protected posts). */
export function EmbedPolicyProvider({ value, children }: { value: EmbedPolicy; children: React.ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export const useEmbedPolicy = () => useContext(Ctx);
