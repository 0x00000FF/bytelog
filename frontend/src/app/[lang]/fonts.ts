import localFont from "next/font/local";

// KoPubWorld (문화체육관광부 · 한국출판인회의), self-hosted from the font-kopubworld package.
// Each weight is 2–3 MB, so only two weights per family are used and nothing is preloaded.
//
// The fonts' own ascent/descent (105% / 49%) sit Hangul glyphs above the middle of the line box,
// so text looked higher than the icons beside it in buttons, pills and menus. The overrides keep
// the same total height but centre the line box on the Hangul glyphs (measured: Dotum spans
// -12.2%..75.8% of the em around the baseline, Batang -12.5%..79.8%).

/** UI text: KoPubWorld 돋움 */
export const dotum = localFont({
  src: [
    { path: "../../../node_modules/font-kopubworld/fonts/KoPubWorld-Dotum-Medium.woff2", weight: "500", style: "normal" },
    { path: "../../../node_modules/font-kopubworld/fonts/KoPubWorld-Dotum-Bold.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-ui",
  declarations: [
    { prop: "ascent-override", value: "108.8%" },
    { prop: "descent-override", value: "45.2%" },
    { prop: "line-gap-override", value: "0%" },
  ],
  display: "swap",
  preload: false,
  fallback: ["Apple SD Gothic Neo", "Malgun Gothic", "sans-serif"],
});

/** Entry text: KoPubWorld 바탕 */
export const batang = localFont({
  src: [
    { path: "../../../node_modules/font-kopubworld/fonts/KoPubWorld-Batang-Medium.woff2", weight: "500", style: "normal" },
    { path: "../../../node_modules/font-kopubworld/fonts/KoPubWorld-Batang-Bold.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-body",
  declarations: [
    { prop: "ascent-override", value: "110.65%" },
    { prop: "descent-override", value: "43.35%" },
    { prop: "line-gap-override", value: "0%" },
  ],
  display: "swap",
  preload: false,
  fallback: ["AppleMyungjo", "Batang", "serif"],
});
