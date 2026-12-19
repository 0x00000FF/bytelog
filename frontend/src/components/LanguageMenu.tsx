"use client";

import { chooseLocale, useI18n } from "@/i18n/client";
import { Select } from "./Select";
import { Icon, faGlobe } from "./icons";

/** The UI language: the packs switched on. Each option names itself in its own language. */
export function LanguageMenu() {
  const { locale, m, packs } = useI18n();
  return (
    <Select<string>
      className="language-menu"
      variant="plain"
      chevron={false}
      label={m.nav.language}
      value={locale}
      onChange={chooseLocale}
      prefix={<Icon icon={faGlobe} />}
      options={packs.map((p) => ({ value: p.code, label: <span dir={p.dir}>{p.name}</span>, text: p.name, lang: p.code }))}
    />
  );
}
