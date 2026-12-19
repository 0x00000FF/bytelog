import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, cache } from "react";
import { BarChart, RankList } from "@/components/charts/BarChart";
import { LineChart } from "@/components/charts/LineChart";
import { Loading } from "@/components/Loading";
import { getI18n } from "@/i18n/server";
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

type SearchParams = PageProps<"/[lang]/admin">["searchParams"];

const daysOf = async (searchParams: SearchParams) => {
  const sp = await searchParams;
  return RANGES.includes(Number(sp.days)) ? Number(sp.days) : 30;
};

/** Every block below awaits the same request. */
const getStats = cache(async (days: number) => apiGet<Stats>(`/api/admin/stats?days=${days}`));

async function RangePicker({ searchParams }: { searchParams: SearchParams }) {
  const [days, { m, plur }] = await Promise.all([daysOf(searchParams), getI18n()]);
  return RANGES.map((d) => <Link key={d} href={`/admin?days=${d}`} className={d === days ? "active" : undefined}>{plur(m.admin.stats.days, d)}</Link>);
}

async function Tiles({ searchParams }: { searchParams: SearchParams }) {
  const [days, { m, plur, num }] = await Promise.all([daysOf(searchParams), getI18n()]);
  const s = await getStats(days);
  if (!s) return null;
  const t = m.admin.stats;
  const tiles = [
    [t.todayViews, s.todayViews], [t.todayVisitors, s.todayVisitors],
    [plur(t.rangeViews, days), s.views], [plur(t.rangeVisitors, days), s.visitors], [t.botViews, s.botViews],
  ] as const;
  return tiles.map(([label, value]) => (
    <div key={label} className="stat-tile"><div className="label">{label}</div><div className="value">{num(value)}</div></div>
  ));
}

async function Daily({ searchParams }: { searchParams: SearchParams }) {
  const [s, { m, fmt }] = await Promise.all([getStats(await daysOf(searchParams)), getI18n()]);
  const t = m.admin.stats;
  return s && (
    <LineChart
      title={t.daily}
      labels={s.daily.map((d) => fmt(t.dayLabel, { m: Number(d.day.slice(5, 7)), d: Number(d.day.slice(8, 10)) }))}
      series={[
        { name: t.views, color: "var(--series-1)", values: s.daily.map((d) => d.views) },
        { name: t.visitors, color: "var(--series-2)", values: s.daily.map((d) => d.visitors) },
      ]}
    />
  );
}

async function Hourly({ searchParams }: { searchParams: SearchParams }) {
  const [s, { m, fmt }] = await Promise.all([getStats(await daysOf(searchParams)), getI18n()]);
  const t = m.admin.stats;
  return s && (
    <BarChart title={t.hourly} valueName={t.views} labels={s.hourly.map((h) => fmt(t.hourLabel, { h: h.hour }))} values={s.hourly.map((h) => h.views)} />
  );
}

async function TopEntries({ searchParams }: { searchParams: SearchParams }) {
  const [s, { m }] = await Promise.all([getStats(await daysOf(searchParams)), getI18n()]);
  return s && (
    <RankList title={m.admin.stats.topEntries} rows={s.topEntries.map((e) => ({
      key: e.key ?? e.label, value: e.views, label: e.key ? <Link href={entryHref(e.key)}>{e.label}</Link> : e.label,
    }))} />
  );
}

async function TopReferrers({ searchParams }: { searchParams: SearchParams }) {
  const [s, { m }] = await Promise.all([getStats(await daysOf(searchParams)), getI18n()]);
  return s && <RankList title={m.admin.stats.topReferrers} rows={s.topReferrers.map((r) => ({ key: r.label, value: r.views, label: r.label }))} />;
}

export async function generateMetadata(): Promise<Metadata> {
  const { m } = await getI18n();
  return { title: m.admin.tabs.stats };
}

export default async function Page({ searchParams }: PageProps<"/[lang]/admin">) {
  const { m, plur } = await getI18n();
  return (
    <>
      <div className="admin-toolbar">
        <h1 className="admin-title">{m.admin.tabs.stats}</h1>
        <span className="spacer" />
        <nav className="range-picker" aria-label={m.admin.stats.range}>
          <Suspense fallback={RANGES.map((d) => <span key={d}>{plur(m.admin.stats.days, d)}</span>)}>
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
