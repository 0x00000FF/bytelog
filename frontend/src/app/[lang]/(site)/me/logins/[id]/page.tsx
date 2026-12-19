import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { LoginBack, LoginDetail } from "@/components/logins/LoginDetail";
import { getI18n } from "@/i18n/server";
import { getAuthState } from "@/lib/session";
import { AccountHead } from "../../_account/AccountTabs";

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.logins.title, robots: { index: false } };
}

async function Detail({ params }: { params: PageProps<"/[lang]/me/logins/[id]">["params"] }) {
  const { id } = await params;
  const { user } = await getAuthState();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/me/logins/${id}`)}`);
  return <LoginDetail url={`/api/me/logins/${encodeURIComponent(id)}`} mine />;
}

export default function Page({ params }: PageProps<"/[lang]/me/logins/[id]">) {
  return (
    <>
      <AccountHead active="logins" />
      <div className="security-page login-detail">
        <LoginBack href="/me/logins" />
        <Suspense fallback={<Loading />}>
          <Detail params={params} />
        </Suspense>
      </div>
    </>
  );
}
