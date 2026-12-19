import { Suspense } from "react";
import { AuthForm } from "@/components/AuthForm";
import { SignInOptions } from "@/components/SignInOptions";
import { apiGet } from "@/lib/api-server";
import type { CommentOptions } from "@/lib/types";

async function Sns({ searchParams }: { searchParams: PageProps<"/[lang]/login">["searchParams"] }) {
  const sp = await searchParams;
  const next = typeof sp.next === "string" && sp.next.startsWith("/") && !sp.next.startsWith("//") ? sp.next : "/";
  const options = await apiGet<CommentOptions>("/api/auth/comment-options");
  return (
    <>
      {sp.error === "external" && <p className="error">로그인하지 못했습니다.</p>}
      {options && options.providers.length > 0 && <SignInOptions options={{ ...options, members: false }} returnUrl={next} />}
    </>
  );
}

export const metadata = { title: "로그인", robots: { index: false } };

export default function Page({ searchParams }: PageProps<"/[lang]/login">) {
  return (
    <>
      <h1 className="page-title">로그인</h1>
      <Suspense>
        <Sns searchParams={searchParams} />
      </Suspense>
      <Suspense>
        <AuthForm mode="login" />
      </Suspense>
    </>
  );
}
