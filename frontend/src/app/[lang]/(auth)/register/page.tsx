import Link from "next/link";
import { Suspense } from "react";
import { AuthForm } from "@/components/AuthForm";
import { Loading } from "@/components/Loading";
import { Icon, faUserPlus } from "@/components/icons";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import type { SiteInfo } from "@/lib/site";

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.nav.register, robots: { index: false } };
}

async function Register() {
  // Read fresh, not from the cached site settings: the form must follow the setting as soon as it changes.
  const [{ registrationOpen, setupRequired }, { m }, site] = await Promise.all([getAuthState(), getI18n(), apiGet<SiteInfo>("/api/site")]);
  if (!registrationOpen) {
    return (
      <div className="auth-panel">
        <header className="auth-head">
          <span className="auth-emblem" aria-hidden="true"><Icon icon={faUserPlus} /></span>
          <h1>{m.nav.register}</h1>
        </header>
        <p className="muted" style={{ textAlign: "center", margin: 0 }}>{m.pages.register.closed}</p>
        <footer className="auth-foot">{m.auth.haveAccount}<Link href="/login">{m.nav.login}</Link></footer>
      </div>
    );
  }
  return (
    <AuthForm
      mode="register"
      requireEmail={!!site?.requireEmailVerification}
      footer={setupRequired ? null : <>{m.auth.haveAccount}<Link href="/login">{m.nav.login}</Link></>}
    />
  );
}

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <Register />
    </Suspense>
  );
}
