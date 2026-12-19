/**
 * Whether the site is installed, asked of the API on every request (never cached): the setup API
 * exists only before installation, so its status answers 200 then and 404 (like any unknown address)
 * after.
 */

const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? "http://localhost:5080";

export type SetupState = "setup" | "installed" | "unknown";

export async function setupState(): Promise<SetupState> {
  try {
    const res = await fetch(`${API_INTERNAL_URL}/api/setup/status`, { cache: "no-store", signal: AbortSignal.timeout(3000) });
    if (res.status === 404) return "installed";
    return res.ok ? "setup" : "unknown";
  } catch {
    return "unknown";
  }
}

export const isSetupPath = (pathname: string) => pathname === "/setup" || pathname.startsWith("/setup/");
