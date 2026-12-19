import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import { LoginHistory } from "./LoginHistory";
import { PasswordForm } from "./PasswordForm";
import { SessionList } from "./SessionList";
import { TwoFactor } from "./TwoFactor";
import type { Security, Session } from "./types";

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.account.title, robots: { index: false } };
}

async function requireUser() {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/me/security");
}

/** Password and two-step verification: only for accounts that sign in with a password. */
async function Credentials() {
  await requireUser();
  const [security, { m }] = await Promise.all([apiGet<Security>("/api/me/security"), getI18n()]);
  if (!security?.hasPassword) return null;
  return (
    <>
      <section>
        <h2>{m.account.password.title}</h2>
        <PasswordForm />
      </section>
      <section>
        <h2>{m.account.twoFactor.title}</h2>
        <TwoFactor initial={security.twoFactor} />
      </section>
    </>
  );
}

async function Sessions() {
  await requireUser();
  const sessions = await apiGet<Session[]>("/api/me/sessions");
  return <SessionList sessions={sessions ?? []} />;
}

export default async function Page() {
  const { m } = await getI18n();
  const t = m.account;
  return (
    <>
      <h1 className="page-title">{t.title}</h1>
      <div className="security-page">
        <Suspense fallback={
          <>
            <section><h2>{t.password.title}</h2><Loading /></section>
            <section><h2>{t.twoFactor.title}</h2><Loading /></section>
          </>
        }>
          <Credentials />
        </Suspense>
        <section>
          <h2>{t.sessions.title}</h2>
          <Suspense fallback={<Loading />}>
            <Sessions />
          </Suspense>
        </section>
        <section>
          <h2>{t.logins.title}</h2>
          <LoginHistory />
        </section>
      </div>
    </>
  );
}
