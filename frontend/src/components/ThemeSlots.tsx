"use client";

import { createContext, useContext } from "react";

const Slots = createContext<Partial<Record<string, React.ReactNode>>>({});

/**
 * The core's own parts of a templated region (components/ThemeRegion): the theme's template says
 * where they go, the core draws them (permissions, forms, protected posts stay the core's).
 */
export function ThemeSlots({ slots, children }: { slots: Partial<Record<string, React.ReactNode>>; children: React.ReactNode }) {
  return <Slots.Provider value={slots}>{children}</Slots.Provider>;
}

export function ThemeSlot({ name }: { name: string }) {
  return <>{useContext(Slots)[name] ?? null}</>;
}
