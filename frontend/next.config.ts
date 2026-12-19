import type { NextConfig } from "next";

/**
 * Where the Next.js server reaches the ASP.NET API. Browsers never talk to it directly: they call
 * same-origin /api/*, which is proxied there, so the auth cookie stays first-party (SameSite=Strict).
 * Rewrites are resolved at build time, so set API_INTERNAL_URL before `next build`.
 */
const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? "http://localhost:5080";

const nextConfig: NextConfig = {
  // The Docker image (frontend/Dockerfile) runs the self-contained server Next.js traces for it.
  output: process.env.BYTELOG_STANDALONE ? "standalone" : undefined,
  cacheComponents: true,
  // app/global-not-found.tsx: addresses no route claims get a real 404 status. (With Cache Components
  // a page's own notFound() runs after the prerendered shell went out with a 200.)
  experimental: { globalNotFound: true },
  partialPrefetching: true,
  poweredByHeader: false,
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_INTERNAL_URL}/api/:path*` }];
  },
  async headers() {
    return [
      {
        // Not /api: those responses keep the API's own headers (files carry a sandboxing CSP).
        source: "/((?!api/).*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
      {
        // Pages get their Content-Security-Policy (with a nonce) from the proxy. What the proxy does
        // not see, the files with an extension (feeds, favicon), loads nothing and is never framed.
        source: "/:path((?!api/|_next/).*\\.[A-Za-z0-9]+)",
        headers: [{ key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'" }],
      },
    ];
  },
};

export default nextConfig;
