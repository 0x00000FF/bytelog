"use client";

import { useState } from "react";
import { useI18n } from "@/i18n/client";
import { THEME_COOKIE, type Theme, type ThemeChoice } from "@/lib/theme";
import { Select } from "./Select";
import { Icon, faCircleHalfStroke, faMoon, faSun } from "./icons";

const ICONS = { system: faCircleHalfStroke, light: faSun, dark: faMoon } as const;

/** Light, dark, or the system's (the default). Applies at once; the cookie carries it to the next page. */
export function ThemeMenu({ theme }: { theme?: Theme }) {
  const { m } = useI18n();
  const [choice, setChoice] = useState<ThemeChoice>(theme ?? "system");
  const choose = (next: ThemeChoice) => {
    setChoice(next);
    const root = document.documentElement;
    if (next === "system") {
      document.cookie = `${THEME_COOKIE}=; path=/; max-age=0; samesite=lax`;
      delete root.dataset.theme;
    } else {
      document.cookie = `${THEME_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
      root.dataset.theme = next;
    }
  };
  return (
    <Select<ThemeChoice>
      className="theme-menu"
      variant="plain"
      chevron={false}
      label={m.nav.theme}
      value={choice}
      onChange={choose}
      prefix={<Icon icon={ICONS[choice]} />}
      options={(["system", "light", "dark"] as const).map((v) => ({
        value: v,
        label: <><Icon icon={ICONS[v]} fixedWidth /> {m.nav.themes[v]}</>,
        text: m.nav.themes[v],
      }))}
    />
  );
}
