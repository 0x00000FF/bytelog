import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import { AccountHead } from "../_account/AccountTabs";
import { SessionList } from "../_account/SessionList";
import type { Session } from "../_account/types";

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.account.sessions.title, robots: { index: false } };
}

async function Sessions() {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/me/sessions");
  const sessions = await apiGet<Session[]>("/api/me/sessions");
  return <SessionList sessions={sessions ?? []} />;
}

export default function Page() {
  return (
    <>
      <AccountHead active="sessions" />
      <div className="security-page">
        <section>
          <Suspense fallback={<Loading />}>
            <Sessions />
          </Suspense>
        </section>
      </div>
    </>
  );
}
