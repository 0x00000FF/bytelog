import { themeCss, type SiteTheme } from "@/lib/theme-engine";

/**
 * The site theme's part of <head>: its variables (values checked in lib/theme-engine) and its own
 * stylesheet, from this site. `:root:root` outranks globals.css's `:root` wherever the two land.
 */
export function ThemeHead({ theme }: { theme: SiteTheme }) {
  return (
    <>
      <style id="site-theme-vars">{themeCss(theme).replace(/^:root/, ":root:root")}</style>
      {theme.style && <link rel="stylesheet" href={theme.style} precedence="site-theme" />}
    </>
  );
}
