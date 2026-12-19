import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { AuthForm } from "@/components/AuthForm";
import { getAuthState } from "@/lib/session";

export const metadata = { title: "가입", robots: { index: false } };

async function Register() {
  const { registrationOpen } = await getAuthState();
  if (!registrationOpen) return <p className="muted">지금은 가입을 받지 않습니다.</p>;
  return <AuthForm mode="register" />;
}

export default function Page() {
  return (
    <>
      <h1 className="page-title">가입</h1>
      <Suspense fallback={<Loading />}>
        <Register />
      </Suspense>
    </>
  );
}
