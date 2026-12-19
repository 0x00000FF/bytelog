"use client";

import { createContext, useContext, useMemo } from "react";
import { ApiError } from "@/lib/api-client";
import { DEFAULT_LOCALE, LOCALE_COOKIE, type Locale } from "./config";
import { makeI18n, type I18n } from "./core";
import type { Messages } from "./messages";

interface ClientI18n extends I18n {
  /** What to show for a failed call: the API's messages in this language, or `fallback`. */
  errorText: (err: unknown, fallback: string) => string[];
}

const Ctx = createContext<ClientI18n | null>(null);

/** Gives Client Components the page's language pack (sent once, from the root layout). */
export function I18nProvider({ locale, messages, children }: { locale: Locale; messages: Messages; children: React.ReactNode }) {
  const value = useMemo<ClientI18n>(() => {
    const i18n = makeI18n(locale, messages);
    return {
      ...i18n,
      errorText: (err, fallback) => (err instanceof ApiError ? err.messages.map(i18n.error) : [fallback]),
    };
  }, [locale, messages]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Messages and formatters for Client Components: `const { m, dateTime } = useI18n()`. */
export function useI18n(): ClientI18n {
  const v = useContext(Ctx);
  if (!v) throw new Error("useI18n outside I18nProvider");
  return v;
}

/** Remembers the language and reloads, so every part of the page comes back in it. */
export function chooseLocale(locale: Locale) {
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=31536000; samesite=lax`;
  window.location.reload();
}

export { DEFAULT_LOCALE };
