"use client";

import { chooseLocale, useI18n } from "@/i18n/client";
import { LOCALES, LOCALE_NAMES, isLocale } from "@/i18n/config";
import { Icon, faGlobe } from "./icons";

/** The UI language. Each option names itself in its own language. */
export function LanguageMenu() {
  const { locale, m } = useI18n();
  return (
    <label className="nav-link language-menu">
      <Icon icon={faGlobe} />
      <select aria-label={m.nav.language} value={locale} onChange={(e) => isLocale(e.target.value) && chooseLocale(e.target.value)}>
        {LOCALES.map((l) => <option key={l} value={l} lang={l}>{LOCALE_NAMES[l]}</option>)}
      </select>
    </label>
  );
}
