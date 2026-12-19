import type { Metadata } from "next";
import { getI18n } from "@/i18n/server";
import { EntryAdmin } from "../EntryAdmin";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: m.admin.tabs.guestbook };
}

export default async function Page() {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="admin-title">{m.admin.tabs.guestbook}</h1>
      <EntryAdmin kind="guestbook" />
    </>
  );
}
