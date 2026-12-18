import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getAuthState } from "@/lib/session";
import { NewPost } from "./NewPost";

export const metadata = { title: "글쓰기", robots: { index: false } };

async function Write() {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/write");
  if (!user.isAdmin) redirect("/");
  return <NewPost />;
}

export default function Page() {
  return (
    <>
      <h1 className="page-title">새 글</h1>
      <Suspense fallback={<p className="muted">불러오는 중…</p>}>
        <Write />
      </Suspense>
    </>
  );
}
