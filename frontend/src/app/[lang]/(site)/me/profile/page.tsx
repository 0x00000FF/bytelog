import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import type { Profile } from "@/lib/types";
import { AccountHead } from "../_account/AccountTabs";
import { ProfileForm } from "./ProfileForm";

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.profile.form.title, robots: { index: false } };
}

async function Load() {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/me/profile");
  const profile = await apiGet<Profile>("/api/me/profile");
  return profile && <ProfileForm profile={profile} />;
}

export default function Page() {
  return (
    <>
      <AccountHead active="profile" />
      <Suspense fallback={<Loading />}>
        <Load />
      </Suspense>
    </>
  );
}
