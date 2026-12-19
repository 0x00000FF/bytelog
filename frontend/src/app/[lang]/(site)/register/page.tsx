import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { AuthForm } from "@/components/AuthForm";
import { getI18n } from "@/i18n/server";
import { getAuthState } from "@/lib/session";

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.nav.register, robots: { index: false } };
}

async function Register() {
  const [{ registrationOpen }, { m }] = await Promise.all([getAuthState(), getI18n()]);
  if (!registrationOpen) return <p className="muted">{m.pages.register.closed}</p>;
  return <AuthForm mode="register" />;
}

export default async function Page() {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="page-title">{m.nav.register}</h1>
      <Suspense fallback={<Loading />}>
        <Register />
      </Suspense>
    </>
  );
}
