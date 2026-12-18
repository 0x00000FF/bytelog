import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getAuthState } from "@/lib/session";
import { NewPost } from "./NewPost";

export const metadata = { title: "글쓰기", robots: { index: false } };

async function Write() {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/write");
  if (!user.isAdmin) return <p className="muted">블로그 주인만 새 글을 쓸 수 있습니다. 글에는 댓글을 달 수 있어요.</p>;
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
