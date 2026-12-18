import { Suspense } from "react";
import { AuthForm } from "@/components/AuthForm";
import { getAuthState } from "@/lib/session";

export const metadata = { title: "가입", robots: { index: false } };

async function Register() {
  const { setupRequired, registrationOpen } = await getAuthState();
  if (!registrationOpen) return <p className="muted">지금은 가입을 받지 않습니다.</p>;
  return (
    <AuthForm
      mode="register"
      intro={setupRequired ? "첫 계정이 블로그 주인(관리자)이 됩니다." : "가입하면 글에 댓글을 달 수 있습니다."}
    />
  );
}

export default function Page() {
  return (
    <>
      <h1 className="page-title">가입</h1>
      <Suspense fallback={<p className="muted">불러오는 중…</p>}>
        <Register />
      </Suspense>
    </>
  );
}
