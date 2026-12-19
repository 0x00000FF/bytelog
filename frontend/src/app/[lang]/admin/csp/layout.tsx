import { getI18n } from "@/i18n/server";
import { CspTabs } from "./CspTabs";
import "@/styles/csp.css";

/** /admin/csp: policy (mode and header), allowed origins (with presets), violation reports. */
export default async function CspLayout({ children }: LayoutProps<"/[lang]/admin/csp">) {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="admin-title">{m.admin.tabs.csp}</h1>
      <CspTabs />
      <div className="csp-admin">{children}</div>
    </>
  );
}
