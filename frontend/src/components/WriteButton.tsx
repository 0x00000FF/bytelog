import Link from "next/link";
import { getI18n } from "@/i18n/server";
import { getAuthState } from "@/lib/session";
import { Icon, faPenToSquare } from "./icons";

/** Beside a list of posts, for those who may write: a new post (in the list's category, if it has one). */
export async function WriteButton({ category }: { category?: string }) {
  const [{ user }, { m }] = await Promise.all([getAuthState(), getI18n()]);
  if (!user?.isAdmin) return null;
  const href = category ? `/write?${new URLSearchParams({ category })}` : "/write";
  return <Link className="list-write" href={href}><Icon icon={faPenToSquare} /> {m.nav.write}</Link>;
}
