import "server-only";
import { cookies } from "next/headers";

/** Where the Next.js server reaches the ASP.NET API. Browsers go through the /api rewrite instead. */
export const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? "http://localhost:5080";

/**
 * GET from the API on behalf of the current visitor (their session cookie is forwarded), so
 * private and author-only data comes back exactly as it would to the browser.
 * Returns null on 404.
 */
export async function apiGet<T>(path: string): Promise<T | null> {
  const cookieHeader = (await cookies()).toString();
  const res = await fetch(`${API_INTERNAL_URL}${path}`, {
    headers: cookieHeader ? { cookie: cookieHeader } : {},
    cache: "no-store",
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${path} -> ${res.status}`);
  return (await res.json()) as T;
}
