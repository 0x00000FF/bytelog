"use client";

import { createContext, useContext } from "react";

/** What the page knows about the writer that the editor needs (admin-only controls). */
const Ctx = createContext<{ isAdmin: boolean }>({ isAdmin: false });

export function EditorEnvProvider({ isAdmin, children }: { isAdmin: boolean; children: React.ReactNode }) {
  return <Ctx.Provider value={{ isAdmin }}>{children}</Ctx.Provider>;
}
export const useEditorEnv = () => useContext(Ctx);
