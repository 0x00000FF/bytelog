import { NextResponse, type NextRequest } from "next/server";
import { LOCALE_COOKIE, findPack, pickLocale } from "@/i18n/config";
import { authGate } from "@/lib/auth-gate";
import { isSetupPath, setupState } from "@/lib/setup-gate";
import { guestbookClosed, isGuestbookPath } from "@/lib/guestbook-gate";
import { LOCALE_HEADER } from "@/i18n/locale-header";
import { loadCsp, newNonce, withNonce } from "@/lib/csp";
import { loadPacks } from "@/lib/langpacks-proxy";

/**
 * Pages live under /[lang], but addresses carry no language: /e/abc is served from /{lang}/e/abc,
 * picked from the language cookie or Accept-Language among the language packs switched on. An
 * explicit /en/... (a shared link) sets the cookie and drops the prefix; a pack that is off (or no
 * pack at all) has no such address: /fr/... is then an address like any other, which no page claims.
 *
 * Every page gets the Content-Security-Policy with a fresh nonce. Next.js reads the nonce from the
 * request's Content-Security-Policy header and puts it on its scripts, so the policy goes on the
 * request too, always under that name (in report-only mode the response header differs). Next.js
 * also copies the response headers set here onto the request, which is why report-only mode sends
 * no enforced policy that could take its place.
 */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const first = pathname.split("/")[1];
  const cookieLocale = request.cookies.get(LOCALE_COOKIE)?.value;
  const packs = await loadPacks(cookieLocale);

  const prefixed = findPack(first, packs.packs);
  if (prefixed) {
    const url = request.nextUrl.clone();
    url.pathname = pathname.slice(first.length + 1) || "/";
    url.search = search;
    const res = NextResponse.redirect(url);
    res.cookies.set(LOCALE_COOKIE, prefixed.code, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
    return res;
  }

  // Before installation every page leads to the setup wizard; after it, the wizard's addresses are
  // missing pages like any other. Asked again on every request.
  const dev = process.env.NODE_ENV === "development";
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0].trim() ?? request.nextUrl.protocol.replace(/:$/, "");
  const [setup, csp] = await Promise.all([setupState(), loadCsp(dev, proto === "https")]);
  const wizard = isSetupPath(pathname);
  if (wizard && setup === "unknown") return new NextResponse(null, { status: 503, headers: { "Retry-After": "5" } });
  if (!wizard && setup === "setup") {
    const url = request.nextUrl.clone();
    url.pathname = "/setup";
    url.search = "";
    return NextResponse.redirect(url);
  }

  // Sign-in and admin pages are refused before anything renders (redirects need no CSP).
  const gated = await authGate(request, pathname);
  if (gated) return gated;

  const nonce = newNonce();

  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete("content-security-policy-report-only");
  requestHeaders.set("content-security-policy", withNonce(csp.policy, nonce));
  requestHeaders.set("x-nonce", nonce);

  const locale = pickLocale(cookieLocale, request.headers.get("accept-language"), packs.packs, packs.default);
  // For pages outside [lang] (the global 404): the language they are shown in.
  requestHeaders.set(LOCALE_HEADER, locale);
  const url = request.nextUrl.clone();
  url.pathname = `/${locale}${pathname === "/" ? "" : pathname}`;
  // Installed: an address no route claims, so the global 404 page (a real 404, like any unknown address).
  if (wizard && setup !== "setup") url.pathname = `/${locale}/_missing${pathname}`;
  // The guestbook, closed by the admin, is missing too.
  if (isGuestbookPath(pathname) && (await guestbookClosed())) url.pathname = `/${locale}/_missing${pathname}`;
  const res = NextResponse.rewrite(url, { request: { headers: requestHeaders } });
  res.headers.set("Vary", "Cookie, Accept-Language");
  for (const h of csp.headers) res.headers.set(h.name, withNonce(h.value, nonce));
  return res;
}

export const config = {
  // Everything but the API, Next's own files and files with an extension (favicon.ico, …).
  matcher: ["/((?!api/|_next/|.*\\.[A-Za-z0-9]+$).*)"],
};
