import type { Metadata } from "next";
import { getI18n } from "@/i18n/server";
import { TagAdmin } from "./TagAdmin";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: m.admin.tabs.tags };
}

export default async function Page() {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="admin-title">{m.admin.tabs.tags}</h1>
      <TagAdmin />
    </>
  );
}
