/**
 * Which video players the page may frame: the admin's CSP decides (frame-src). An embed the CSP
 * would block is shown as a card linking to the video instead of an empty black box.
 */
export interface EmbedPolicy { youtube: boolean; vimeo: boolean }
export const NO_EMBEDS: EmbedPolicy = { youtube: false, vimeo: false };

/** Reads frame-src (or default-src) of a Content-Security-Policy header value. */
export function embedPolicy(csp: string | null | undefined): EmbedPolicy {
  if (!csp) return NO_EMBEDS;
  const directives = new Map(csp.split(";").map((d) => d.trim().split(/\s+/)).filter((p) => p[0]).map((p) => [p[0].toLowerCase(), p.slice(1)]));
  const sources = directives.get("frame-src") ?? directives.get("child-src") ?? directives.get("default-src") ?? [];
  const allows = (host: string) => sources.some((s) => {
    if (s === "*" || s === "https:") return true;
    const m = /^https:\/\/(\*\.)?([^/:]+)(?::\d+)?(\/.*)?$/i.exec(s);
    if (!m) return false;
    const h = m[2].toLowerCase();
    return m[1] ? host === h || host.endsWith(`.${h}`) : host === h;
  });
  return { youtube: allows("www.youtube-nocookie.com"), vimeo: allows("player.vimeo.com") };
}
