import { Suspense } from "react";
import { requireAdmin } from "@/lib/admin";
import { apiGet } from "@/lib/api-server";
import { TagAdmin, type AdminTag } from "./TagAdmin";

export const metadata = { title: "태그" };

async function Load() {
  await requireAdmin("/admin/tags");
  return <TagAdmin initial={(await apiGet<AdminTag[]>("/api/admin/tags")) ?? []} />;
}

export default function Page() {
  return <Suspense fallback={<p className="muted">불러오는 중…</p>}><Load /></Suspense>;
}
