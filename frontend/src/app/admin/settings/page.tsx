import { Suspense } from "react";
import { requireAdmin } from "@/lib/admin";
import { apiGet } from "@/lib/api-server";
import { CommentSettingsForm, type CommentSettings } from "./CommentSettingsForm";

export const metadata = { title: "댓글 설정" };

async function Load() {
  await requireAdmin("/admin/settings");
  const s = await apiGet<CommentSettings>("/api/admin/settings/comments");
  return s && <CommentSettingsForm initial={s} />;
}

export default function Page() {
  return <Suspense fallback={<p className="muted">불러오는 중…</p>}><Load /></Suspense>;
}
