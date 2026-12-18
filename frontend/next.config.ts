import type { NextConfig } from "next";

/**
 * Where the Next.js server reaches the ASP.NET API. Browsers never talk to it directly: they call
 * same-origin /api/*, which is proxied there, so the auth cookie stays first-party (SameSite=Strict).
 * Rewrites are resolved at build time, so set API_INTERNAL_URL before `next build`.
 */
const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? "http://localhost:5080";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_INTERNAL_URL}/api/:path*` }];
  },
  async headers() {
    return [
      {
        // Pages only: /api responses keep the API's own headers (files carry a sandboxing CSP).
        source: "/((?!api/).*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
