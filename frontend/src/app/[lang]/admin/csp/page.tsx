import type { Metadata } from "next";
import { getI18n } from "@/i18n/server";
import { CspAdmin } from "./CspAdmin";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: m.admin.tabs.csp };
}

export default async function Page() {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="admin-title">{m.admin.tabs.csp}</h1>
      <CspAdmin />
    </>
  );
}
