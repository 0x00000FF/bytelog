import type { Metadata } from "next";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { getI18n } from "@/i18n/server";
import { VerifyEmail } from "./VerifyEmail";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: m.auth.verifyEmail.title, robots: { index: false } };
}

/** Where the link in the confirmation mail lands; works signed out. */
export default async function Page() {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="page-title">{m.auth.verifyEmail.title}</h1>
      <Suspense fallback={<Loading />}>
        <VerifyEmail />
      </Suspense>
    </>
  );
}
