import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { Avatar } from "@/components/Avatar";
import { EntryList } from "@/components/EntryList";
import { Loading } from "@/components/Loading";
import { intlLocale } from "@/i18n/config";
import { getI18n, getLocale } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import type { EntrySummary, Page, Profile } from "@/lib/types";
import { renderCards } from "@/lib/theme-regions";

const getProfile = cache((username: string) => apiGet<Profile>(`/api/users/${encodeURIComponent(username)}`));

export async function generateMetadata({ params }: PageProps<"/[lang]/u/[username]">): Promise<Metadata> {
  const [p, { m }] = await Promise.all([getProfile(decodeURIComponent((await params).username)), getI18n()]);
  return { title: p?.name ?? m.profile.user.fallbackTitle, description: p?.bio?.slice(0, 160) };
}

type Params = PageProps<"/[lang]/u/[username]">["params"];

async function ProfileHead({ params }: { params: Params }) {
  const [profile, { locale }] = await Promise.all([getProfile(decodeURIComponent((await params).username)), getI18n()]);
  if (!profile) notFound();
  const joined = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium", timeZone: "Asia/Seoul" }).format(new Date(profile.joinedAt));
  return (
    <>
      <header className="profile-head">
        <Avatar name={profile.name} url={profile.avatarUrl} size={88} />
        <div>
          <h1 className="page-title profile-name">{profile.name}</h1>
          <p className="muted">@{profile.username} · {joined}</p>
        </div>
      </header>
      {profile.bio && <p className="plain profile-bio">{profile.bio}</p>}
    </>
  );
}

async function Posts({ params, searchParams }: { params: Params; searchParams: PageProps<"/[lang]/u/[username]">["searchParams"] }) {
  const username = decodeURIComponent((await params).username);
  const [sp, lang] = await Promise.all([searchParams, getLocale()]);
  const page = typeof sp.page === "string" ? sp.page : "1";
  const posts = await apiGet<Page<EntrySummary>>(`/api/entries?${new URLSearchParams({ author: username, page, lang })}`);
  return posts && posts.total > 0 && <EntryList page={posts} basePath={`/u/${encodeURIComponent(username)}`} cards={await renderCards(posts.items)} />;
}

export default function Page({ params, searchParams }: PageProps<"/[lang]/u/[username]">) {
  return (
    <>
      <Suspense fallback={<Loading />}>
        <ProfileHead params={params} />
      </Suspense>
      <Suspense fallback={<Loading />}>
        <Posts params={params} searchParams={searchParams} />
      </Suspense>
    </>
  );
}
