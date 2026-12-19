import type { Metadata } from "next";
import { getI18n } from "@/i18n/server";
import { CspSources } from "../CspSources";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: `${m.csp.tabs.sources} · ${m.admin.tabs.csp}` };
}

export default function Page() {
  return <CspSources />;
}
