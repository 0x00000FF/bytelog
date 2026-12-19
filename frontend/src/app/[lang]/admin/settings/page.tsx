import type { Metadata } from "next";
import { getI18n } from "@/i18n/server";
import { CommentSettingsForm } from "./CommentSettingsForm";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: m.admin.titles.settings };
}

export default async function Page() {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="admin-title">{m.admin.titles.settings}</h1>
      <CommentSettingsForm />
    </>
  );
}
