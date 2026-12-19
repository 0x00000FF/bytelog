import localFont from "next/font/local";

// KoPubWorld (문화체육관광부 · 한국출판인회의), self-hosted from the font-kopubworld package.
// Each weight is 2–3 MB, so only two weights per family are used and nothing is preloaded.

/** UI text: KoPubWorld 돋움 */
export const dotum = localFont({
  src: [
    { path: "../../../node_modules/font-kopubworld/fonts/KoPubWorld-Dotum-Medium.woff2", weight: "500", style: "normal" },
    { path: "../../../node_modules/font-kopubworld/fonts/KoPubWorld-Dotum-Bold.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-ui",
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
  display: "swap",
  preload: false,
  fallback: ["AppleMyungjo", "Batang", "serif"],
});
