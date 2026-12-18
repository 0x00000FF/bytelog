import "server-only";
import { redirect } from "next/navigation";
import { getAuthState } from "./session";

/** Admin pages: signed-out visitors go to login, everyone else who is not an admin goes home. */
export async function requireAdmin(path: string) {
  const { user } = await getAuthState();
  if (!user) redirect(`/login?next=${encodeURIComponent(path)}`);
  if (!user.isAdmin) redirect("/");
  return user;
}
