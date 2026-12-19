import { connection } from "next/server";
import { API_INTERNAL_URL } from "@/lib/api-server";

/**
 * /favicon.ico, for browsers that ask for it without reading the page: the site icon the API serves
 * (the admin's, or the built-in one), passed through with a short cache.
 */
export async function GET(request: Request) {
  await connection();
  const ifNoneMatch = request.headers.get("if-none-match");
  let res: Response;
  try {
    res = await fetch(`${API_INTERNAL_URL}/api/site/icon/favicon.ico`, {
      cache: "no-store",
      headers: ifNoneMatch ? { "If-None-Match": ifNoneMatch } : {},
      signal: AbortSignal.timeout(3_000),
    });
  } catch {
    return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const etag = res.headers.get("etag");
  const headers = new Headers({ "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" });
  if (etag) headers.set("ETag", etag);
  if (res.status === 304) return new Response(null, { status: 304, headers });
  if (!res.ok || !res.body) return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
  headers.set("Content-Type", "image/x-icon");
  return new Response(res.body, { headers });
}
