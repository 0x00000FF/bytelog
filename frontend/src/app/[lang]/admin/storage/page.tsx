import type { Metadata } from "next";
import { PasswordPromptProvider } from "@/components/PasswordPrompt";
import { getI18n } from "@/i18n/server";
import { getAuthState } from "@/lib/session";
import { StoragePanel } from "./StoragePanel";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: m.admin.titles.storage };
}

export default async function Page() {
  const [{ m }, { user }] = await Promise.all([getI18n(), getAuthState()]);
  return (
    <PasswordPromptProvider account={{ username: user?.username ?? "", name: user?.name, avatarUrl: user?.avatarUrl }}>
      <h1 className="admin-title">{m.admin.titles.storage}</h1>
      <StoragePanel />
    </PasswordPromptProvider>
  );
}
