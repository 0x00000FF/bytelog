import { Suspense } from "react";
import { requireAdmin } from "@/lib/admin";
import { EntryAdmin } from "../EntryAdmin";

export const metadata = { title: "글" };

async function Guard() {
  await requireAdmin("/admin/posts");
  return <EntryAdmin kind="posts" />;
}

export default function Page() {
  return <Suspense fallback={<p className="muted">불러오는 중…</p>}><Guard /></Suspense>;
}
