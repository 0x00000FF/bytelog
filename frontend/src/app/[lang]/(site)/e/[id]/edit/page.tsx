import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import type { Thread } from "@/lib/types";
import { EditEntry } from "./EditEntry";
import { EditGuestbook } from "./EditGuestbook";
import { EmbedPolicyProvider } from "@/components/doc/EmbedPolicy";
import { EditorEnvProvider } from "@/components/editor/EditorEnv";
import { requestEmbedPolicy } from "@/lib/doc/embeds-server";

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.common.edit, robots: { index: false } };
}

async function Edit({ params }: { params: PageProps<"/[lang]/e/[id]/edit">["params"] }) {
  const { id } = await params;
  const [thread, auth, { m }] = await Promise.all([apiGet<Thread>(`/api/entries/${encodeURIComponent(id)}`), getAuthState(), getI18n()]);
  if (!auth.user) redirect(`/login?next=/e/${id}/edit`);
  if (!thread || !thread.entry.canEdit) notFound();
  if (thread.entry.kind === "guestbook") {
    return (
      <>
        <h1 className="page-title">{m.pages.edit.guestbook}</h1>
        <EmbedPolicyProvider value={await requestEmbedPolicy()}>
          <EditGuestbook entry={thread.entry} />
        </EmbedPolicyProvider>
      </>
    );
  }
  // A reply in a protected post's thread is encrypted with the post's key.
  const post = thread.ancestors[0];
  const postProtection = thread.replyMustBeProtected && post ? post.protection : null;
  return (
    <>
      <h1 className="page-title">{thread.entry.parentId ? m.pages.edit.reply : m.pages.edit.post}</h1>
      <EmbedPolicyProvider value={await requestEmbedPolicy()}>
        <EditorEnvProvider isAdmin={auth.user.isAdmin}>
          <EditEntry entry={thread.entry} postProtection={postProtection} />
        </EditorEnvProvider>
      </EmbedPolicyProvider>
    </>
  );
}

export default function Page({ params }: PageProps<"/[lang]/e/[id]/edit">) {
  return (
    <Suspense fallback={<Loading />}>
      <Edit params={params} />
    </Suspense>
  );
}
