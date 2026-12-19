/**
 * Whether the admin closed the guestbook, asked of the API (never cached) by the proxy for the
 * guestbook's address only: closed, it is a real 404 like any address no page claims. When the API
 * can't say, the page itself decides (it shows the not-found page then too).
 */

const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? "http://localhost:5080";

export const isGuestbookPath = (pathname: string) => pathname === "/guestbook" || pathname === "/guestbook/";

export async function guestbookClosed(): Promise<boolean> {
  try {
    const res = await fetch(`${API_INTERNAL_URL}/api/auth/comment-options`, { cache: "no-store", signal: AbortSignal.timeout(3000) });
    if (!res.ok) return false;
    return ((await res.json()) as { guestbook?: boolean }).guestbook === false;
  } catch {
    return false;
  }
}
