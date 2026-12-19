import type { Directive } from "./shared";

export type PresetGroup = "video" | "audio" | "images" | "fonts" | "embeds";

export interface CspPreset {
  key: string;
  group: PresetGroup;
  /** The service's own name; a translated name, if any, comes from the csp pack (presetNames). */
  name: string;
  sources: Partial<Record<Directive, string[]>>;
}

/**
 * Origins the common services serve from. Turning a preset on adds exactly these to the form;
 * nothing is applied until the admin saves. Script hosts are left out on purpose: with
 * 'strict-dynamic' browsers ignore host allowlists in script-src.
 */
export const PRESETS: CspPreset[] = [
  { key: "youtube", group: "video", name: "YouTube",
    sources: { "frame-src": ["https://www.youtube-nocookie.com", "https://www.youtube.com"], "img-src": ["https://i.ytimg.com"] } },
  { key: "vimeo", group: "video", name: "Vimeo",
    sources: { "frame-src": ["https://player.vimeo.com"], "img-src": ["https://i.vimeocdn.com"] } },
  { key: "twitch", group: "video", name: "Twitch",
    sources: { "frame-src": ["https://player.twitch.tv", "https://clips.twitch.tv"] } },
  { key: "spotify", group: "audio", name: "Spotify", sources: { "frame-src": ["https://open.spotify.com"] } },
  { key: "soundcloud", group: "audio", name: "SoundCloud", sources: { "frame-src": ["https://w.soundcloud.com"] } },
  { key: "naver", group: "images", name: "NAVER", sources: { "img-src": ["https://*.pstatic.net"] } },
  { key: "kakao", group: "images", name: "Kakao", sources: { "img-src": ["https://*.kakaocdn.net"] } },
  { key: "github", group: "images", name: "GitHub", sources: { "img-src": ["https://*.githubusercontent.com"] } },
  { key: "google", group: "images", name: "Google", sources: { "img-src": ["https://*.googleusercontent.com"] } },
  { key: "gravatar", group: "images", name: "Gravatar", sources: { "img-src": ["https://*.gravatar.com"] } },
  { key: "imgur", group: "images", name: "Imgur", sources: { "img-src": ["https://i.imgur.com"] } },
  { key: "unsplash", group: "images", name: "Unsplash", sources: { "img-src": ["https://images.unsplash.com"] } },
  { key: "googleFonts", group: "fonts", name: "Google Fonts",
    sources: { "style-src": ["https://fonts.googleapis.com"], "font-src": ["https://fonts.gstatic.com"] } },
  { key: "jsdelivr", group: "fonts", name: "jsDelivr",
    sources: { "style-src": ["https://cdn.jsdelivr.net"], "font-src": ["https://cdn.jsdelivr.net"], "img-src": ["https://cdn.jsdelivr.net"] } },
  { key: "cdnjs", group: "fonts", name: "cdnjs",
    sources: { "style-src": ["https://cdnjs.cloudflare.com"], "font-src": ["https://cdnjs.cloudflare.com"] } },
  { key: "codepen", group: "embeds", name: "CodePen", sources: { "frame-src": ["https://codepen.io"] } },
  { key: "codesandbox", group: "embeds", name: "CodeSandbox", sources: { "frame-src": ["https://codesandbox.io"] } },
  { key: "googleMaps", group: "embeds", name: "Google Maps", sources: { "frame-src": ["https://www.google.com/maps/embed"] } },
];

export const PRESET_GROUPS: PresetGroup[] = ["video", "audio", "images", "fonts", "embeds"];

const pairs = (p: CspPreset) => Object.entries(p.sources).flatMap(([d, list]) => (list ?? []).map((v) => [d as Directive, v] as const));

/** "on" when every origin of the preset is in the form, "partial" when some are. */
export function presetState(p: CspPreset, sources: Record<Directive, string[]>): "on" | "partial" | "off" {
  const all = pairs(p);
  const have = all.filter(([d, v]) => sources[d].includes(v)).length;
  return have === all.length ? "on" : have > 0 ? "partial" : "off";
}

/** Adds the preset's origins (keeping the order of what is there). */
export function withPreset(p: CspPreset, sources: Record<Directive, string[]>): Record<Directive, string[]> {
  const next = { ...sources };
  for (const [d, v] of pairs(p)) if (!next[d].includes(v)) next[d] = [...next[d], v];
  return next;
}

/** Removes the preset's origins, except those another fully turned-on preset also needs. */
export function withoutPreset(p: CspPreset, sources: Record<Directive, string[]>): Record<Directive, string[]> {
  const keep = new Set(PRESETS.filter((o) => o.key !== p.key && presetState(o, sources) === "on").flatMap((o) => pairs(o).map(([d, v]) => `${d} ${v}`)));
  const next = { ...sources };
  for (const [d, v] of pairs(p)) if (!keep.has(`${d} ${v}`)) next[d] = next[d].filter((x) => x !== v);
  return next;
}
