const BASE = "https://site.invalid";

/**
 * Where to go after signing in: only a path on this site. Browsers drop tabs and line breaks from
 * a URL and read "\" as "/", so "/\t/evil.example" would otherwise leave for another site; such
 * characters are refused, and the path is the one the URL parser makes of it.
 */
export function safeNext(next: unknown): string {
  if (typeof next !== "string" || next.length > 500 || !next.startsWith("/") || next.startsWith("//")) return "/";
  if (/[\\\u0000-\u0020\u007f]/.test(next)) return "/";
  try {
    const url = new URL(next, BASE);
    return url.origin === BASE ? url.pathname + url.search + url.hash : "/";
  } catch {
    return "/";
  }
}
