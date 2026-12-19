import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { Loading } from "@/components/Loading";
import { Icon, faChevronLeft } from "@/components/icons";
import { getI18n } from "@/i18n/server";
import { UserHead, UserProvider } from "./UserData";
import { UserTabs, type UserTab } from "./UserTabs";

type Params = Promise<{ username: string }>;

/** "{username}", or "{username} · {tab}" for the tabs past the overview. */
export async function userMetadata(params: Params, tab?: "sessions" | "logins"): Promise<Metadata> {
  const username = decodeURIComponent((await params).username);
  if (!tab) return { title: username };
  const { m } = await getI18n();
  return { title: `${username} · ${m.users[tab]}` };
}

async function Frame({ params, active, children }: { params: Params; active: UserTab; children: ReactNode }) {
  const username = decodeURIComponent((await params).username);
  return (
    <UserProvider username={username}>
      <UserHead />
      <UserTabs username={username} active={active} />
      {children}
    </UserProvider>
  );
}

/** A user's page: the way back to the list, the user's head, the tab bar, then the tab's own part. */
export async function UserPage({ params, active, children }: { params: Params; active: UserTab; children: ReactNode }) {
  const { m } = await getI18n();
  return (
    <>
      <nav className="admin-back">
        <Link href="/admin/users"><Icon icon={faChevronLeft} /> {m.admin.tabs.users}</Link>
      </nav>
      <Suspense fallback={<Loading />}>
        <Frame params={params} active={active}>{children}</Frame>
      </Suspense>
    </>
  );
}
