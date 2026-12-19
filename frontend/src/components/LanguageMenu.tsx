"use client";

import { chooseLocale, useI18n } from "@/i18n/client";
import { LOCALES, LOCALE_NAMES, type Locale } from "@/i18n/config";
import { Select } from "./Select";
import { Icon, faGlobe } from "./icons";

/** The UI language. Each option names itself in its own language. */
export function LanguageMenu() {
  const { locale, m } = useI18n();
  return (
    <Select<Locale>
      className="language-menu"
      variant="plain"
      chevron={false}
      label={m.nav.language}
      value={locale}
      onChange={chooseLocale}
      prefix={<Icon icon={faGlobe} />}
      options={LOCALES.map((l) => ({ value: l, label: LOCALE_NAMES[l], lang: l }))}
    />
  );
}
