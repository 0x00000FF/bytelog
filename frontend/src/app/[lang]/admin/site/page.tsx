import type { Metadata } from "next";
import { getI18n } from "@/i18n/server";
import { SiteSettingsForm } from "./SiteSettingsForm";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: m.admin.titles.site };
}

export default async function Page() {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="admin-title">{m.admin.titles.site}</h1>
      <SiteSettingsForm />
    </>
  );
}
