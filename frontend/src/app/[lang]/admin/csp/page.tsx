import type { Metadata } from "next";
import { getI18n } from "@/i18n/server";
import { CspPolicy } from "./CspPolicy";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: `${m.csp.tabs.policy} · ${m.admin.tabs.csp}` };
}

export default function Page() {
  return <CspPolicy />;
}
