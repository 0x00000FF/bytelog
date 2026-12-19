import { TabLinks } from "@/components/TabLinks";
import { getI18n } from "@/i18n/server";

const TABS = [
  { tab: "overview", path: "" },
  { tab: "sessions", path: "/sessions" },
  { tab: "logins", path: "/logins" },
] as const;

export type UserTab = (typeof TABS)[number]["tab"];

/**
 * One user's tab bar. Each page names its own tab: pages are served from /{lang}/… by a rewrite,
 * so the highlight can't come from the pathname without arriving after hydration. A click marks the
 * new tab at once (TabLinks); the next page's `active` takes over when it arrives.
 */
export async function UserTabs({ username, active }: { username: string; active: UserTab }) {
  const { m } = await getI18n();
  return (
    <TabLinks
      className="page-tabs"
      label={username}
      current={active}
      items={TABS.map(({ tab, path }) => ({ key: tab, href: `/admin/users/${encodeURIComponent(username)}${path}`, label: m.users.tabs[tab] }))}
    />
  );
}
