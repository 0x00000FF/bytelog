import type { Metadata } from "next";
import { getI18n } from "@/i18n/server";
import { IntegrationsForm } from "./IntegrationsForm";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: m.admin.tabs.integrations };
}

export default async function Page() {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="admin-title">{m.admin.tabs.integrations}</h1>
      <IntegrationsForm />
    </>
  );
}
