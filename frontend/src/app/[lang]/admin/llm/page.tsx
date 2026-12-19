import type { Metadata } from "next";
import { getI18n } from "@/i18n/server";
import { LlmSettingsForm } from "./LlmSettingsForm";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: m.admin.tabs.llm };
}

export default async function Page() {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="admin-title">{m.admin.tabs.llm}</h1>
      <LlmSettingsForm />
    </>
  );
}
