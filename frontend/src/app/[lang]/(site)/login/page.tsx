import { Suspense } from "react";
import { AuthForm } from "@/components/AuthForm";
import { SignInOptions } from "@/components/SignInOptions";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import type { CommentOptions } from "@/lib/types";

async function Sns({ searchParams }: { searchParams: PageProps<"/[lang]/login">["searchParams"] }) {
  const sp = await searchParams;
  const next = typeof sp.next === "string" && sp.next.startsWith("/") && !sp.next.startsWith("//") ? sp.next : "/";
  const [options, { m }] = await Promise.all([apiGet<CommentOptions>("/api/auth/comment-options"), getI18n()]);
  return (
    <>
      {sp.error === "external" && <p className="error">{m.pages.login.externalFailed}</p>}
      {sp.error === "suspended" && <p className="error">{m.errors["auth.suspended"]}</p>}
      {options && options.providers.length > 0 && <SignInOptions options={{ ...options, members: false }} returnUrl={next} />}
    </>
  );
}

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.nav.login, robots: { index: false } };
}

export default async function Page({ searchParams }: PageProps<"/[lang]/login">) {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="page-title">{m.nav.login}</h1>
      <Suspense>
        <Sns searchParams={searchParams} />
      </Suspense>
      <Suspense>
        <AuthForm mode="login" />
      </Suspense>
    </>
  );
}
