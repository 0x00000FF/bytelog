import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { getI18n } from "@/i18n/server";
import { SignedIn } from "@/lib/guards";
import { getAuthState } from "@/lib/session";
import { NewPost } from "./NewPost";
import { EmbedPolicyProvider } from "@/components/doc/EmbedPolicy";
import { EditorEnvProvider } from "@/components/editor/EditorEnv";
import { requestEmbedPolicy } from "@/lib/doc/embeds-server";

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.nav.write, robots: { index: false } };
}

async function Write({ searchParams }: { searchParams: PageProps<"/[lang]/write">["searchParams"] }) {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/write");
  if (!user.isAdmin) redirect("/");
  const draft = (await searchParams).draft;
  const draftId = typeof draft === "string" && /^[0-9a-f-]{36}$/i.test(draft) ? draft : undefined;
  // The editor shows video players the page's CSP allows, and offers the admin to allow the others.
  return (
    <EmbedPolicyProvider value={await requestEmbedPolicy()}>
      <EditorEnvProvider isAdmin={user.isAdmin}>
        <NewPost draftId={draftId} />
      </EditorEnvProvider>
    </EmbedPolicyProvider>
  );
}

async function Heading() {
  const { m } = await getI18n();
  return <h1 className="page-title">{m.pages.write.heading}</h1>;
}

export default function Page({ searchParams }: PageProps<"/[lang]/write">) {
  return (
    // Not even the heading before the visitor is known to be an admin.
    <Suspense fallback={null}>
      <SignedIn admin next="/write">
        <Heading />
        <Suspense fallback={<Loading />}>
          <Write searchParams={searchParams} />
        </Suspense>
      </SignedIn>
    </Suspense>
  );
}
