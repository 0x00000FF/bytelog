/**
 * Light or dark. No cookie: the visitor's system (prefers-color-scheme) decides, live. A choice
 * from the header's theme menu is kept in this cookie and rendered as data-theme on <html>, which
 * sets the root's color-scheme; every colour is a light-dark() pair that follows it.
 */
export const THEME_COOKIE = "bytelog-theme";
export type Theme = "light" | "dark";
export type ThemeChoice = Theme | "system";

export function parseTheme(value: string | undefined | null): Theme | undefined {
  return value === "light" || value === "dark" ? value : undefined;
}
