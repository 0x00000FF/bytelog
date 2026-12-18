import Link from "next/link";
import { Suspense } from "react";
import { BarChart, RankList } from "@/components/charts/BarChart";
import { LineChart } from "@/components/charts/LineChart";
import { requireAdmin } from "@/lib/admin";
import { apiGet } from "@/lib/api-server";
import { entryHref } from "@/lib/format";

interface Stats {
  days: number; views: number; visitors: number; todayViews: number; todayVisitors: number; botViews: number;
  daily: { day: string; views: number; visitors: number }[];
  hourly: { hour: number; views: number }[];
  topEntries: { label: string; key: string | null; views: number }[];
  topReferrers: { label: string; key: string | null; views: number }[];
}

const RANGES = [7, 30, 90];
const fmtDay = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

async function Dashboard({ searchParams }: { searchParams: PageProps<"/admin">["searchParams"] }) {
  await requireAdmin("/admin");
  const sp = await searchParams;
  const days = RANGES.includes(Number(sp.days)) ? Number(sp.days) : 30;
  const s = await apiGet<Stats>(`/api/admin/stats?days=${days}`);
  if (!s) return null;
  const tiles = [
    ["오늘 조회", s.todayViews], ["오늘 방문자", s.todayVisitors],
    [`${days}일 조회`, s.views], [`${days}일 방문자`, s.visitors], ["봇 요청", s.botViews],
  ] as const;

  return (
    <>
      <div className="admin-toolbar">
        <span className="spacer" />
        <nav className="range-picker" aria-label="기간">
          {RANGES.map((d) => <Link key={d} href={`/admin?days=${d}`} className={d === days ? "active" : ""}>{d}일</Link>)}
        </nav>
      </div>
      <div className="stat-tiles">
        {tiles.map(([label, value]) => (
          <div key={label} className="stat-tile"><div className="label">{label}</div><div className="value">{value.toLocaleString("ko-KR")}</div></div>
        ))}
      </div>
      <LineChart
        title="일별 조회와 방문자"
        labels={s.daily.map((d) => fmtDay(d.day))}
        series={[
          { name: "조회", color: "var(--series-1)", values: s.daily.map((d) => d.views) },
          { name: "방문자", color: "var(--series-2)", values: s.daily.map((d) => d.visitors) },
        ]}
      />
      <div className="stats-row">
        <BarChart title="시간대별 조회" labels={s.hourly.map((h) => `${h.hour}시`)} values={s.hourly.map((h) => h.views)} />
      </div>
      <div className="stats-grid">
        <RankList title="많이 본 글" rows={s.topEntries.map((e) => ({
          key: e.key ?? e.label, value: e.views, label: e.key ? <Link href={entryHref(e.key)}>{e.label}</Link> : e.label,
        }))} />
        <RankList title="유입 경로" rows={s.topReferrers.map((r) => ({ key: r.label, value: r.views, label: r.label }))} />
      </div>
    </>
  );
}

export const metadata = { title: "통계" };

export default function Page({ searchParams }: PageProps<"/admin">) {
  return (
    <Suspense fallback={<p className="muted">불러오는 중…</p>}>
      <Dashboard searchParams={searchParams} />
    </Suspense>
  );
}
