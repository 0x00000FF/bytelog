/**
 * The pages' Content-Security-Policy, for the proxy. The API builds it (GET /api/site/csp, from the
 * admin's settings) with "{nonce}" where each request's nonce goes; it is kept here for a few
 * seconds. When the API cannot be reached, the last policy it gave is used, or the default one:
 * a page never goes out without a policy.
 */

const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? "http://localhost:5080";
const PLACEHOLDER = "{nonce}";
const TTL_MS = 10_000;
/** After a failed fetch, how long to keep serving what we have before asking again. */
const RETRY_MS = 5_000;
const TIMEOUT_MS = 1_500;

export interface CspConfig {
  mode: "enforce" | "report";
  /** The policy whose nonce Next.js reads from the request (and applies to its scripts). */
  policy: string;
  /** Response headers: the policy (or its report-only form), X-Frame-Options, Reporting-Endpoints. */
  headers: { name: string; value: string }[];
}

const RESPONSE_HEADERS = new Set(["content-security-policy", "content-security-policy-report-only", "x-frame-options", "reporting-endpoints"]);

/** The policy with no admin sources, the same text the API builds for an empty configuration. */
function defaultConfig(dev: boolean, https: boolean): CspConfig {
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${PLACEHOLDER}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${dev ? " ws: wss:" : ""}`,
    "media-src 'self' blob:",
    "frame-src 'none'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(https ? ["upgrade-insecure-requests"] : []),
    "report-uri /api/csp-report",
    // Chrome registers Reporting-Endpoints only on https pages (and then ignores report-uri).
    ...(https ? ["report-to csp"] : []),
  ].join("; ");
  return {
    mode: "enforce",
    policy,
    headers: [
      { name: "Content-Security-Policy", value: policy },
      { name: "X-Frame-Options", value: "DENY" },
      ...(https ? [{ name: "Reporting-Endpoints", value: 'csp="/api/csp-report"' }] : []),
    ],
  };
}

const safeValue = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length < 16_384 && !/[\r\n\0]/.test(v);

/** Only what we expect goes into headers: known names, single-line values, a nonce slot in the policy. */
function parse(x: unknown): CspConfig | null {
  if (!x || typeof x !== "object") return null;
  const { mode, policy, headers } = x as Partial<CspConfig>;
  if ((mode !== "enforce" && mode !== "report") || !safeValue(policy) || !policy.includes(`'nonce-${PLACEHOLDER}'`)) return null;
  if (!Array.isArray(headers) || headers.length === 0) return null;
  for (const h of headers) {
    if (!h || typeof h.name !== "string" || !RESPONSE_HEADERS.has(h.name.toLowerCase()) || !safeValue(h.value)) return null;
  }
  return { mode, policy, headers: headers.map((h) => ({ name: h.name, value: h.value })) };
}

interface Entry { config: CspConfig; at: number }
const cache = new Map<string, Entry>();
const failedAt = new Map<string, number>();
const inflight = new Map<string, Promise<CspConfig | null>>();

async function fetchConfig(dev: boolean, https: boolean): Promise<CspConfig | null> {
  try {
    const res = await fetch(`${API_INTERNAL_URL}/api/site/csp?dev=${dev}&https=${https}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return res.ok ? parse(await res.json()) : null;
  } catch {
    return null;
  }
}

export async function loadCsp(dev: boolean, https: boolean): Promise<CspConfig> {
  const key = `${dev}|${https}`;
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.config;
  if (now - (failedAt.get(key) ?? 0) < RETRY_MS) return hit?.config ?? defaultConfig(dev, https);

  let pending = inflight.get(key);
  if (!pending) {
    pending = fetchConfig(dev, https).finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  const fresh = await pending;
  if (fresh) {
    cache.set(key, { config: fresh, at: Date.now() });
    failedAt.delete(key);
    return fresh;
  }
  failedAt.set(key, Date.now());
  return hit?.config ?? defaultConfig(dev, https);
}

/** 18 random bytes, base64: what goes into 'nonce-…' and onto every script tag. */
export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes));
}

export const withNonce = (value: string, nonce: string) => value.replaceAll(PLACEHOLDER, nonce);
