import { Suspense } from "react";
import { AuthForm } from "@/components/AuthForm";

export const metadata = { title: "로그인", robots: { index: false } };

export default function Page() {
  return (
    <>
      <h1 className="page-title">로그인</h1>
      <Suspense>
        <AuthForm mode="login" />
      </Suspense>
    </>
  );
}
