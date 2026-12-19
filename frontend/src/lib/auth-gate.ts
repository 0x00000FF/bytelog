import { NextResponse, type NextRequest } from "next/server";

/**
 * Pages that need a signed-in visitor (or an admin) are refused here, before any rendering starts:
 * the layouts check again, but by then the page has already begun to stream.
 */
const RULES: { match: (path: string) => boolean; admin: boolean }[] = [
  { match: (p) => p === "/admin" || p.startsWith("/admin/"), admin: true },
  { match: (p) => p === "/write", admin: true },
  { match: (p) => p === "/me" || p.startsWith("/me/"), admin: false },
  { match: (p) => /^\/e\/[^/]+\/(edit|history)\/?$/.test(p), admin: false },
];

const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? "http://localhost:5080";

interface State { user: { isAdmin: boolean } | null }

/** A redirect when the page at `pathname` may not be shown to this visitor; null to go on. */
export async function authGate(request: NextRequest, pathname: string): Promise<NextResponse | null> {
  const rule = RULES.find((r) => r.match(pathname));
  if (!rule) return null;

  const toLogin = () => {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = `?next=${encodeURIComponent(pathname + request.nextUrl.search)}`;
    return NextResponse.redirect(url);
  };
  const cookie = request.headers.get("cookie");
  if (!cookie) return toLogin();

  let state: State;
  try {
    const res = await fetch(`${API_INTERNAL_URL}/api/auth/state`, {
      headers: { cookie }, cache: "no-store", signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`auth state ${res.status}`);
    state = (await res.json()) as State;
  } catch {
    // The API can't say who this is: show nothing rather than guess.
    return new NextResponse(null, { status: 503, headers: { "Retry-After": "5" } });
  }
  if (!state.user) return toLogin();
  if (rule.admin && !state.user.isAdmin) {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return null;
}
