import "server-only";
import { redirect } from "next/navigation";
import { getAuthState } from "./session";

/**
 * Renders `children` only for a signed-in visitor (an admin, with `admin`); anyone else is sent
 * to the login page (or home) before any of the protected content is rendered. Put it inside a
 * Suspense boundary with no visible fallback, so nothing of the page shows while it decides.
 */
export async function SignedIn({ next, admin = false, children }: { next: string; admin?: boolean; children: React.ReactNode }) {
  const { user } = await getAuthState();
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  if (admin && !user.isAdmin) redirect("/");
  return children;
}
