import { Suspense } from "react";
import { requireAdmin } from "@/lib/admin";
import { VisitLog } from "./VisitLog";

export const metadata = { title: "접속 기록" };

async function Guard() {
  await requireAdmin("/admin/visits");
  return <VisitLog />;
}

export default function Page() {
  return <Suspense fallback={<p className="muted">불러오는 중…</p>}><Guard /></Suspense>;
}
