import { TabLinks } from "@/components/TabLinks";
import { getI18n } from "@/i18n/server";

const TABS = [
  { tab: "profile", href: "/me/profile" },
  { tab: "security", href: "/me/security" },
  { tab: "sessions", href: "/me/sessions" },
  { tab: "logins", href: "/me/logins" },
] as const;

export type AccountTab = (typeof TABS)[number]["tab"];

/**
 * The account pages' tab bar. Each page names its own tab: pages are served from /{lang}/… by a
 * rewrite, so the highlight can't come from the pathname without arriving after hydration. A click
 * marks the new tab at once (TabLinks); the next page's `active` takes over when it arrives.
 */
export async function AccountTabs({ active }: { active: AccountTab }) {
  const { m } = await getI18n();
  return (
    <TabLinks
      className="page-tabs"
      label={m.account.heading}
      current={active}
      items={TABS.map(({ tab, href }) => ({ key: tab, href, label: m.account.tabs[tab] }))}
    />
  );
}

/** The account heading and tab bar every account page starts with. */
export async function AccountHead({ active }: { active: AccountTab }) {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="page-title account-title">{m.account.heading}</h1>
      <AccountTabs active={active} />
    </>
  );
}
