import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { getI18n } from "@/i18n/server";
import { API_INTERNAL_URL } from "@/lib/api-server";
import { SetupWizard, type SetupStatus } from "./SetupWizard";
import "@/styles/auth.css";
import "@/styles/setup.css";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: m.setup.title, robots: { index: false, follow: false } };
}

/** Asked again on every render: once the site is installed this page does not exist. */
async function Wizard() {
  const status = await fetch(`${API_INTERNAL_URL}/api/setup/status`, { cache: "no-store" });
  if (status.status !== 200) notFound();
  const license = await fetch(`${API_INTERNAL_URL}/api/setup/license`, { cache: "no-store" });
  if (license.status !== 200) notFound();
  return <SetupWizard status={(await status.json()) as SetupStatus} license={await license.text()} />;
}

export default function Page() {
  return (
    <main className="auth-shell">
      <div className="auth-card setup-card">
        <Suspense fallback={<Loading />}>
          <Wizard />
        </Suspense>
      </div>
    </main>
  );
}
