import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Avatar } from "@/components/Avatar";
import { EntryList } from "@/components/EntryList";
import { apiGet } from "@/lib/api-server";
import { formatDateTime } from "@/lib/format";
import type { EntrySummary, Page, Profile } from "@/lib/types";

const getProfile = (username: string) => apiGet<Profile>(`/api/users/${encodeURIComponent(username)}`);

export async function generateMetadata({ params }: PageProps<"/u/[username]">): Promise<Metadata> {
  const p = await getProfile(decodeURIComponent((await params).username));
  return { title: p?.name ?? "사용자", description: p?.bio?.slice(0, 160) };
}

async function ProfilePage({ params, searchParams }: {
  params: PageProps<"/u/[username]">["params"];
  searchParams: PageProps<"/u/[username]">["searchParams"];
}) {
  const username = decodeURIComponent((await params).username);
  const sp = await searchParams;
  const page = typeof sp.page === "string" ? sp.page : "1";
  const [profile, posts] = await Promise.all([
    getProfile(username),
    apiGet<Page<EntrySummary>>(`/api/entries?${new URLSearchParams({ author: username, page })}`),
  ]);
  if (!profile) notFound();
  return (
    <>
      <header className="profile-head">
        <Avatar name={profile.name} url={profile.avatarUrl} size={88} />
        <div>
          <h1 className="page-title profile-name">{profile.name}</h1>
          <p className="muted">@{profile.username} · {formatDateTime(profile.joinedAt).split(" 오")[0]}</p>
        </div>
      </header>
      {profile.bio && <p className="plain profile-bio">{profile.bio}</p>}
      {posts && posts.total > 0 && <EntryList page={posts} basePath={`/u/${encodeURIComponent(username)}`} />}
    </>
  );
}

export default function Page({ params, searchParams }: PageProps<"/u/[username]">) {
  return (
    <Suspense fallback={<p className="muted">불러오는 중…</p>}>
      <ProfilePage params={params} searchParams={searchParams} />
    </Suspense>
  );
}
