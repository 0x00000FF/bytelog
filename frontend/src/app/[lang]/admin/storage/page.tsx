import type { Metadata } from "next";
import { getI18n } from "@/i18n/server";
import { StoragePanel } from "./StoragePanel";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: m.admin.titles.storage };
}

export default async function Page() {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="admin-title">{m.admin.titles.storage}</h1>
      <StoragePanel />
    </>
  );
}
