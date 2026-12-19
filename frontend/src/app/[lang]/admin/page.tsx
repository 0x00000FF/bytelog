import Link from "next/link";
import { Suspense, cache } from "react";
import { BarChart, RankList } from "@/components/charts/BarChart";
import { LineChart } from "@/components/charts/LineChart";
import { Loading } from "@/components/Loading";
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

type SearchParams = PageProps<"/[lang]/admin">["searchParams"];

const daysOf = async (searchParams: SearchParams) => {
  const sp = await searchParams;
  return RANGES.includes(Number(sp.days)) ? Number(sp.days) : 30;
};

/** Every block below awaits the same request. */
const getStats = cache(async (days: number) => apiGet<Stats>(`/api/admin/stats?days=${days}`));

async function RangePicker({ searchParams }: { searchParams: SearchParams }) {
  const days = await daysOf(searchParams);
  return RANGES.map((d) => <Link key={d} href={`/admin?days=${d}`} className={d === days ? "active" : undefined}>{d}일</Link>);
}

async function Tiles({ searchParams }: { searchParams: SearchParams }) {
  const days = await daysOf(searchParams);
  const s = await getStats(days);
  if (!s) return null;
  const tiles = [
    ["오늘 조회", s.todayViews], ["오늘 방문자", s.todayVisitors],
    [`${days}일 조회`, s.views], [`${days}일 방문자`, s.visitors], ["봇 요청", s.botViews],
  ] as const;
  return tiles.map(([label, value]) => (
    <div key={label} className="stat-tile"><div className="label">{label}</div><div className="value">{value.toLocaleString("ko-KR")}</div></div>
  ));
}

async function Daily({ searchParams }: { searchParams: SearchParams }) {
  const s = await getStats(await daysOf(searchParams));
  return s && (
    <LineChart
      title="일별 조회와 방문자"
      labels={s.daily.map((d) => fmtDay(d.day))}
      series={[
        { name: "조회", color: "var(--series-1)", values: s.daily.map((d) => d.views) },
        { name: "방문자", color: "var(--series-2)", values: s.daily.map((d) => d.visitors) },
      ]}
    />
  );
}

async function Hourly({ searchParams }: { searchParams: SearchParams }) {
  const s = await getStats(await daysOf(searchParams));
  return s && <BarChart title="시간대별 조회" labels={s.hourly.map((h) => `${h.hour}시`)} values={s.hourly.map((h) => h.views)} />;
}

async function TopEntries({ searchParams }: { searchParams: SearchParams }) {
  const s = await getStats(await daysOf(searchParams));
  return s && (
    <RankList title="많이 본 글" rows={s.topEntries.map((e) => ({
      key: e.key ?? e.label, value: e.views, label: e.key ? <Link href={entryHref(e.key)}>{e.label}</Link> : e.label,
    }))} />
  );
}

async function TopReferrers({ searchParams }: { searchParams: SearchParams }) {
  const s = await getStats(await daysOf(searchParams));
  return s && <RankList title="유입 경로" rows={s.topReferrers.map((r) => ({ key: r.label, value: r.views, label: r.label }))} />;
}

export const metadata = { title: "통계" };

export default function Page({ searchParams }: PageProps<"/[lang]/admin">) {
  return (
    <>
      <div className="admin-toolbar">
        <h1 className="admin-title">통계</h1>
        <span className="spacer" />
        <nav className="range-picker" aria-label="기간">
          <Suspense fallback={RANGES.map((d) => <span key={d}>{d}일</span>)}>
            <RangePicker searchParams={searchParams} />
          </Suspense>
        </nav>
      </div>
      <div className="stat-tiles">
        <Suspense fallback={<div className="stat-tile"><Loading inline /></div>}>
          <Tiles searchParams={searchParams} />
        </Suspense>
      </div>
      <div className="stats-block"><Suspense fallback={<Loading />}><Daily searchParams={searchParams} /></Suspense></div>
      <div className="stats-row stats-block"><Suspense fallback={<Loading />}><Hourly searchParams={searchParams} /></Suspense></div>
      <div className="stats-grid">
        <div className="stats-block"><Suspense fallback={<Loading />}><TopEntries searchParams={searchParams} /></Suspense></div>
        <div className="stats-block"><Suspense fallback={<Loading />}><TopReferrers searchParams={searchParams} /></Suspense></div>
      </div>
    </>
  );
}
