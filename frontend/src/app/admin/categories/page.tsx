import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Icon, faFolderOpen } from "@/components/icons";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import type { Category } from "@/lib/types";
import { CategoryManager } from "./CategoryManager";

export const metadata = { title: "카테고리", robots: { index: false } };

async function Manage() {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/admin/categories");
  if (!user.isAdmin) redirect("/");
  const categories = (await apiGet<Category[]>("/api/categories")) ?? [];
  return <CategoryManager initial={categories} />;
}

export default function Page() {
  return (
    <>
      <h1 className="page-title"><Icon icon={faFolderOpen} /> 카테고리</h1>
      <Suspense fallback={<p className="muted">불러오는 중…</p>}>
        <Manage />
      </Suspense>
    </>
  );
}
