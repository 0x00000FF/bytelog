import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import type { Profile } from "@/lib/types";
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

export default async function Page() {
  const { m } = await getI18n();
  return (
    <>
      <h1 className="page-title">{m.profile.form.title}</h1>
      <Suspense fallback={<Loading />}>
        <Load />
      </Suspense>
    </>
  );
}
