import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import type { Profile } from "@/lib/types";
import { ProfileForm } from "./ProfileForm";

export const metadata = { title: "프로필", robots: { index: false } };

async function Load() {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/me/profile");
  const profile = await apiGet<Profile>("/api/me/profile");
  return profile && <ProfileForm profile={profile} />;
}

export default function Page() {
  return (
    <>
      <h1 className="page-title">프로필</h1>
      <Suspense fallback={<Loading />}>
        <Load />
      </Suspense>
    </>
  );
}
