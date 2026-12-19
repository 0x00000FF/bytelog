import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { getI18n } from "@/i18n/server";
import { getAuthState } from "@/lib/session";
import { AccountHead } from "../_account/AccountTabs";
import { LoginHistory } from "../_account/LoginHistory";

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.account.logins.title, robots: { index: false } };
}

async function History() {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/me/logins");
  return <LoginHistory />;
}

export default function Page() {
  return (
    <>
      <AccountHead active="logins" />
      <div className="security-page">
        <section>
          <Suspense fallback={<Loading />}>
            <History />
          </Suspense>
        </section>
      </div>
    </>
  );
}
