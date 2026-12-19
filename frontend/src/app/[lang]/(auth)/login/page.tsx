import Link from "next/link";
import { Suspense } from "react";
import { AuthForm } from "@/components/AuthForm";
import { SignInOptions } from "@/components/SignInOptions";
import { Icon, faCircleExclamation } from "@/components/icons";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import type { ProviderOption } from "@/lib/types";

type SearchParams = PageProps<"/[lang]/login">["searchParams"];

const safeNext = (next: unknown) =>
  typeof next === "string" && next.startsWith("/") && !next.startsWith("//") ? next : "/";

/** SNS and SSO buttons the admin allows for signing in, sending the visitor back where they came from. */
async function Sns({ searchParams }: { searchParams: SearchParams }) {
  const next = safeNext((await searchParams).next);
  const providers = await apiGet<ProviderOption[]>("/api/auth/sign-in-options");
  return providers && providers.length > 0
    ? <SignInOptions options={{ members: false, guests: false, providers }} returnUrl={next} />
    : null;
}

/** An SNS sign-in that came back with an error. */
async function Notice({ searchParams }: { searchParams: SearchParams }) {
  const [{ error }, { m }] = await Promise.all([searchParams, getI18n()]);
  const text = error === "external" ? m.pages.login.externalFailed
    : error === "suspended" ? m.errors["auth.suspended"]
    : error === "not_linked" ? m.errors["sso.not_linked"]
    : null;
  return text && <div className="auth-alert" role="alert"><Icon icon={faCircleExclamation} /><p>{text}</p></div>;
}

async function Footer() {
  const [{ registrationOpen }, { m }] = await Promise.all([getAuthState(), getI18n()]);
  return registrationOpen ? <>{m.auth.noAccount}<Link href="/register">{m.nav.register}</Link></> : null;
}

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.nav.login, robots: { index: false } };
}

export default function Page({ searchParams }: PageProps<"/[lang]/login">) {
  return (
    <Suspense>
      <AuthForm
        mode="login"
        notice={<Suspense><Notice searchParams={searchParams} /></Suspense>}
        alternatives={<Suspense><Sns searchParams={searchParams} /></Suspense>}
        footer={<Suspense><Footer /></Suspense>}
      />
    </Suspense>
  );
}
