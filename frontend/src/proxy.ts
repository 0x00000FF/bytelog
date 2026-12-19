import { NextResponse, type NextRequest } from "next/server";
import { LOCALE_COOKIE, isLocale, pickLocale } from "@/i18n/config";

/**
 * Pages live under /[lang], but addresses carry no language: /e/abc is served from /{lang}/e/abc,
 * picked from the language cookie or Accept-Language. An explicit /en/... (a shared link) sets the
 * cookie and drops the prefix.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const first = pathname.split("/")[1];

  if (isLocale(first)) {
    const url = request.nextUrl.clone();
    url.pathname = pathname.slice(first.length + 1) || "/";
    url.search = search;
    const res = NextResponse.redirect(url);
    res.cookies.set(LOCALE_COOKIE, first, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
    return res;
  }

  const locale = pickLocale(request.cookies.get(LOCALE_COOKIE)?.value, request.headers.get("accept-language"));
  const url = request.nextUrl.clone();
  url.pathname = `/${locale}${pathname === "/" ? "" : pathname}`;
  const res = NextResponse.rewrite(url);
  res.headers.set("Vary", "Cookie, Accept-Language");
  return res;
}

export const config = {
  // Everything but the API, Next's own files and files with an extension (favicon.ico, …).
  matcher: ["/((?!api/|_next/|.*\\.[A-Za-z0-9]+$).*)"],
};
