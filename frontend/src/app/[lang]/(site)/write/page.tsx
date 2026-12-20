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
import { apiGet } from "@/lib/api-server";
import type { Category } from "@/lib/types";

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.nav.write, robots: { index: false } };
}

async function Write({ searchParams }: { searchParams: PageProps<"/[lang]/write">["searchParams"] }) {
  const sp = await searchParams;
  // From a category's list: the new post starts in that category (when it exists).
  const wanted = typeof sp.category === "string" ? sp.category : undefined;
  const { user } = await getAuthState();
  if (!user) redirect(`/login?next=${encodeURIComponent(writePath(wanted))}`);
  if (!user.isAdmin) redirect("/");
  const draftId = typeof sp.draft === "string" && /^[0-9a-f-]{36}$/i.test(sp.draft) ? sp.draft : undefined;
  const category = wanted && (await apiGet<Category[]>("/api/categories"))?.some((c) => c.slug === wanted) ? wanted : undefined;
  // The editor shows video players the page's CSP allows, and offers the admin to allow the others.
  return (
    <EmbedPolicyProvider value={await requestEmbedPolicy()}>
      <EditorEnvProvider isAdmin={user.isAdmin}>
        <NewPost draftId={draftId} category={category} />
      </EditorEnvProvider>
    </EmbedPolicyProvider>
  );
}

async function Heading() {
  const { m } = await getI18n();
  return <h1 className="page-title">{m.pages.write.heading}</h1>;
}

/** Where the login page sends the visitor back to: this page, with its category. */
const writePath = (category: string | undefined) => (category ? `/write?${new URLSearchParams({ category })}` : "/write");

async function Guarded({ searchParams }: { searchParams: PageProps<"/[lang]/write">["searchParams"] }) {
  const sp = await searchParams;
  return (
    <SignedIn admin next={writePath(typeof sp.category === "string" ? sp.category : undefined)}>
      <Heading />
      <Suspense fallback={<Loading />}>
        <Write searchParams={searchParams} />
      </Suspense>
    </SignedIn>
  );
}

export default function Page({ searchParams }: PageProps<"/[lang]/write">) {
  return (
    // Not even the heading before the visitor is known to be an admin.
    <Suspense fallback={null}>
      <Guarded searchParams={searchParams} />
    </Suspense>
  );
}
