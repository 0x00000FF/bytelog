"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { describeDevice } from "@/app/[lang]/(site)/me/_account/device";
import { Loading } from "@/components/Loading";
import { Icon, faArrowUpRightFromSquare, faCheck, faChevronLeft, faCircleExclamation, faCopy } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { ApiError, api } from "@/lib/api-client";
import { countryName, flagEmoji } from "./Place";
import type { LoginDetailDto, Seen } from "./types";
import "@/styles/logins.css";

type Obj = Record<string, unknown>;
type Row = [key: string, label: ReactNode, value: ReactNode];

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});

/** Top-level fingerprint fields shown in their own places; anything else goes under "other". */
const SHOWN = new Set(["userAgent", "platform", "languages", "timeZone", "locale", "screen", "hardware", "features",
  "webgl", "canvas", "audio", "fonts", "clientHints"]);

/**
 * One sign-in in full: summary, GeoIP, browser and device, fingerprint signals, and for admins the
 * other accounts seen with the same browser. `url` is the API path of the sign-in; `mine` marks the
 * session this page is open in.
 */
export function LoginDetail({ url, mine = false, admin = false }: { url: string; mine?: boolean; admin?: boolean }) {
  const { m } = useI18n();
  const [data, setData] = useState<LoginDetailDto | null>(null);
  const [currentSession, setCurrentSession] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "failed">("loading");

  useEffect(() => {
    let live = true;
    const sessions = mine
      ? api<{ id: string; current: boolean }[]>("/api/me/sessions").then((s) => s.find((x) => x.current)?.id ?? null, () => null)
      : Promise.resolve(null);
    Promise.all([api<LoginDetailDto>(url), sessions]).then(([d, current]) => {
      if (!live) return;
      setData(d);
      setCurrentSession(current);
      setState("ready");
    }, (e) => {
      if (live) setState(e instanceof ApiError && (e.status === 404 || e.status === 400) ? "missing" : "failed");
    });
    return () => { live = false; };
  }, [url, mine]);

  if (state === "loading") return <Loading />;
  if (state === "missing") return <p className="empty login-missing">{m.logins.notFound}</p>;
  if (state === "failed" || !data) return <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>;
  return (
    <>
      <Summary d={data} current={!!data.sessionId && data.sessionId === currentSession} />
      <GeoSection d={data} />
      <DeviceSection d={data} />
      <FingerprintSection d={data} />
      {admin && <OthersSection names={data.otherAccounts ?? []} />}
    </>
  );
}

/** A two-column key/value table; rows whose value is `undefined` are left out. */
function KeyValues({ rows, className }: { rows: Row[]; className?: string }) {
  const shown = rows.filter(([, , v]) => v !== undefined);
  if (shown.length === 0) return null;
  return (
    <div className="admin-table-wrap">
      <table className={`admin-table security-table login-kv${className ? ` ${className}` : ""}`}>
        <tbody>
          {shown.map(([key, label, value]) => (
            <tr key={key} data-key={key}>
              <th scope="row">{label}</th>
              <td>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function useValue() {
  const { m, num } = useI18n();
  /** A signal for display: yes/no, lists joined, objects as compact JSON, "—" for nothing. */
  return function value(v: unknown): ReactNode {
    if (v === null || v === undefined || v === "") return "—";
    if (typeof v === "boolean") return v ? m.logins.yes : m.logins.no;
    if (typeof v === "number") return num(v);
    if (Array.isArray(v)) return v.length === 0 ? "—" : v.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(", ");
    if (typeof v === "object") return <code>{JSON.stringify(v)}</code>;
    return String(v);
  };
}

function Summary({ d, current }: { d: LoginDetailDto; current: boolean }) {
  const { m, dateTime } = useI18n();
  const t = m.logins.summary;
  const results: Record<string, string> = m.logins.results;
  const methods: Record<string, string> = m.logins.methods;
  return (
    <section className="login-summary">
      <h2>{t.title}</h2>
      <KeyValues rows={[
        ["at", t.at, <time key="at" dateTime={d.at}>{dateTime(d.at)}</time>],
        ["result", t.result, (
          <span key="result" className={d.result === "success" ? "badge badge-success" : "badge badge-failure"}>{results[d.result] ?? d.result}</span>
        )],
        ["method", t.method, methods[d.method] ?? d.method],
        ["session", t.session, !d.sessionId ? "—" : (
          <span className="badges">
            <span className={d.sessionLive ? "badge badge-success" : "badge"}>{d.sessionLive ? t.live : t.ended}</span>
            {d.sessionLive && current && <span className="badge badge-current">{t.current}</span>}
          </span>
        )],
      ]} />
    </section>
  );
}

function GeoSection({ d }: { d: LoginDetailDto }) {
  const { m, locale } = useI18n();
  const t = m.logins.geo;
  const g = d.geo;
  const ip: Row = ["ip", t.ip, d.ip ? <code>{d.ip}</code> : "—"];
  let rows: Row[];
  if (!g) rows = [ip, ["place", t.place, <span key="none" className="muted">{m.logins.none}</span>]];
  else if (g.private) rows = [ip, ["place", t.place, <span key="private" className="badge">{t.private}</span>]];
  else {
    const flag = flagEmoji(g.countryCode);
    const country = countryName(locale, g.countryCode, g.country);
    const { latitude: lat, longitude: lon } = g;
    rows = [
      ip,
      ["country", t.country, country ? (
        <span className="login-place">
          {flag && <span className="flag" aria-hidden>{flag} </span>}
          {country}{g.countryCode && <span className="muted"> ({g.countryCode.toUpperCase()})</span>}
        </span>
      ) : "—"],
      ["region", t.region, g.region || "—"],
      ["city", t.city, g.city || "—"],
      ["coordinates", t.coordinates, lat != null && lon != null ? (
        <span className="coords">
          <span>{lat.toFixed(4)}, {lon.toFixed(4)}</span>
          <a href={`https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=10/${lat}/${lon}`} target="_blank" rel="noopener noreferrer">
            {t.map} <Icon icon={faArrowUpRightFromSquare} />
          </a>
        </span>
      ) : "—"],
      ["timeZone", t.timeZone, g.timeZone || "—"],
      ["network", t.network, g.asn != null || g.organization ? (
        <span>{g.asn != null && <code>AS{g.asn}</code>}{g.asn != null && g.organization && " · "}{g.organization}</span>
      ) : "—"],
    ];
  }
  return (
    <section className="login-geo">
      <h2>{t.title}</h2>
      <KeyValues rows={rows} />
      {g && !g.private && (
        <p className="geo-attribution">
          <a href="https://db-ip.com" target="_blank" rel="noopener noreferrer">{t.attribution}</a>
        </p>
      )}
    </section>
  );
}

/** "Chromium 131, Google Chrome 131" from `[{ brand, version }]`. */
const brandList = (v: unknown) =>
  Array.isArray(v) ? v.map((b) => (isObj(b) ? `${b.brand ?? "?"} ${b.version ?? ""}`.trim() : String(b))).join(", ") || "—" : v;

function DeviceSection({ d }: { d: LoginDetailDto }) {
  const { m } = useI18n();
  const value = useValue();
  const t = m.logins.device;
  const fp = obj(d.fingerprint);
  const hints = isObj(fp.clientHints) ? fp.clientHints : null;
  const hintLabels: Record<string, string> = t.hints;
  const hintOrder = ["brands", "fullVersionList", "mobile", "platform", "platformVersion", "architecture", "bitness", "model", "wow64"];
  const fpUa = typeof fp.userAgent === "string" ? fp.userAgent : null;
  return (
    <section className="login-device">
      <h2>{t.title}</h2>
      <KeyValues rows={[
        ["device", t.device, describeDevice(d.userAgent ?? fpUa) ?? m.account.sessions.unknownDevice],
        ["userAgent", t.userAgent, d.userAgent ? <code className="wrap">{d.userAgent}</code> : "—"],
        ["browserUserAgent", t.browserUserAgent, fpUa && fpUa !== d.userAgent ? <code className="wrap">{fpUa}</code> : undefined],
        ["platform", t.platform, "platform" in fp ? value(fp.platform) : undefined],
        ["acceptLanguage", t.acceptLanguage, d.acceptLanguage ? <code className="wrap">{d.acceptLanguage}</code> : "—"],
      ]} />
      {d.clientHints && Object.keys(d.clientHints).length > 0 && (
        <>
          <h3>{t.headerHints}</h3>
          <KeyValues className="mono-keys" rows={Object.entries(d.clientHints).map(([k, v]) => [k, <code key={k}>{k}</code>, <code key="v" className="wrap">{String(v)}</code>])} />
        </>
      )}
      {hints && (
        <>
          <h3>{t.browserHints}</h3>
          <KeyValues rows={[
            ...hintOrder.filter((k) => k in hints).map((k): Row => [k, hintLabels[k], k === "brands" || k === "fullVersionList" ? brandList(hints[k]) as ReactNode : value(hints[k])]),
            ...Object.keys(hints).filter((k) => !hintOrder.includes(k)).map((k): Row => [k, <code key={k}>{k}</code>, value(hints[k])]),
          ]} />
        </>
      )}
    </section>
  );
}

function SeenLine({ seen, firstTime }: { seen: Seen; firstTime?: boolean }) {
  const { m, plur, dateTime } = useI18n();
  if (seen.count === 0) return <>—</>;
  return (
    <span className="badges">
      <span className="seen">{plur(m.logins.fingerprint.seen, seen.count, { date: seen.firstSeen ? dateTime(seen.firstSeen) : "—" })}</span>
      {firstTime && <span className="badge badge-new">{m.logins.fingerprint.firstTime}</span>}
    </span>
  );
}

function CopyHash({ hash }: { hash: string }) {
  const { m } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <span className="fp-hash">
      <code>{hash}</code>
      <button type="button" className="icon-button" aria-label={copied ? m.logins.fingerprint.copied : m.common.copy} title={m.common.copy}
        onClick={() => navigator.clipboard.writeText(hash).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {})}>
        <Icon icon={copied ? faCheck : faCopy} />
      </button>
    </span>
  );
}

function FingerprintSection({ d }: { d: LoginDetailDto }) {
  const { m, fmt, num } = useI18n();
  const value = useValue();
  const t = m.logins.fingerprint;
  const s = t.signals;
  const fp = d.fingerprint;
  const firstTime = !!d.fingerprintHash && !!d.sameFingerprint.firstSeen &&
    new Date(d.sameFingerprint.firstSeen).getTime() === new Date(d.at).getTime();

  const head = (
    <KeyValues rows={[
      ["hash", t.hash, d.fingerprintHash ? <CopyHash hash={d.fingerprintHash} /> : <span className="muted">{m.logins.none}</span>],
      ["sameFingerprint", t.browser, d.fingerprintHash ? <SeenLine seen={d.sameFingerprint} firstTime={firstTime} /> : undefined],
      ["sameIp", t.ip, d.ip ? <SeenLine seen={d.sameIp} /> : undefined],
    ]} />
  );
  if (!fp || Object.keys(fp).length === 0) {
    return (
      <section className="login-fingerprint">
        <h2>{t.title}</h2>
        {head}
      </section>
    );
  }

  const screen = obj(fp.screen);
  const hw = obj(fp.hardware);
  const webgl = isObj(fp.webgl) ? fp.webgl : null;
  const features = obj(fp.features);
  const fonts = Array.isArray(fp.fonts) ? fp.fonts.map(String) : null;
  const n = (v: unknown, template: string) => (typeof v === "number" ? fmt(template, { n: num(v) }) : value(v));
  /** Fields of `o` the named rows don't cover, under their own names. */
  const rest = (o: Obj, known: string[]): Row[] =>
    Object.keys(o).filter((k) => !known.includes(k)).map((k) => [k, <code key={k}>{k}</code>, value(o[k])]);
  const mono = (v: unknown) => (typeof v === "string" && v ? <code className="wrap">{v}</code> : value(v));
  const dnt = (v: unknown) => (v === "1" ? m.logins.yes : v === "0" ? m.logins.no : value(v));

  const groups: { key: string; title: ReactNode; rows: Row[] }[] = [
    { key: "screen", title: t.groups.screen, rows: [
      ["resolution", s.resolution, typeof screen.width === "number" && typeof screen.height === "number"
        ? `${num(screen.width)} × ${num(screen.height)}` : value(screen.width ?? screen.height)],
      ["colorDepth", s.colorDepth, n(screen.colorDepth, t.bits)],
      ["pixelRatio", s.pixelRatio, value(screen.pixelRatio)],
      ...rest(screen, ["width", "height", "colorDepth", "pixelRatio"]),
    ] },
    { key: "hardware", title: t.groups.hardware, rows: [
      ["cores", s.cores, value(hw.cores)],
      ["memory", s.memory, n(hw.memoryGb, t.gb)],
      ["touchPoints", s.touchPoints, value(hw.touchPoints)],
      ...rest(hw, ["cores", "memoryGb", "touchPoints"]),
    ] },
    { key: "language", title: t.groups.language, rows: [
      ["languages", s.languages, value(fp.languages)],
      ["locale", s.locale, value(fp.locale)],
      ["timeZone", s.timeZone, value(fp.timeZone)],
    ] },
    { key: "webgl", title: t.groups.webgl, rows: webgl ? [
      ["vendor", s.vendor, value(webgl.vendor)],
      ["renderer", s.renderer, value(webgl.renderer)],
      ["version", s.version, value(webgl.version)],
      ["maxTextureSize", s.maxTextureSize, value(webgl.maxTextureSize)],
      ...rest(webgl, ["vendor", "renderer", "version", "maxTextureSize"]),
    ] : [["webgl", t.groups.webgl, "—"]] },
    { key: "hashes", title: t.groups.hashes, rows: [
      ["canvas", s.canvas, mono(fp.canvas)],
      ["audio", s.audio, mono(fp.audio)],
    ] },
    { key: "features", title: t.groups.features, rows: [
      ...(["cookies", "doNotTrack", "pdfViewer", "webdriver", "darkMode", "reducedMotion", "coarsePointer"] as const)
        .map((k): Row => [k, s[k], k === "doNotTrack" ? dnt(features[k]) : value(features[k])]),
      ...rest(features, ["cookies", "doNotTrack", "pdfViewer", "webdriver", "darkMode", "reducedMotion", "coarsePointer"]),
    ] },
  ];
  const other = Object.keys(fp).filter((k) => !SHOWN.has(k));
  if (other.length > 0) groups.push({ key: "other", title: t.groups.other, rows: other.map((k) => [k, <code key={k}>{k}</code>, value(fp[k])]) });

  return (
    <section className="login-fingerprint">
      <h2>{t.title}</h2>
      {head}
      <div className="fp-groups">
        {groups.map((g) => (
          <div key={g.key} className="fp-group" data-group={g.key}>
            <h3>{g.title}</h3>
            <KeyValues rows={g.rows} />
          </div>
        ))}
        <div className="fp-group fp-fonts" data-group="fonts">
          <h3>{t.groups.fonts}{fonts && <span className="count">{num(fonts.length)}</span>}</h3>
          {fonts && fonts.length > 0
            ? <ul className="font-list">{fonts.map((f) => <li key={f}>{f}</li>)}</ul>
            : <p className="muted">—</p>}
        </div>
      </div>
      <details className="raw-json">
        <summary>{t.raw}</summary>
        <pre>{JSON.stringify(fp, null, 2)}</pre>
      </details>
    </section>
  );
}

function OthersSection({ names }: { names: string[] }) {
  const { m } = useI18n();
  return (
    <section className="login-others">
      <h2>{m.logins.others.title}</h2>
      {names.length === 0 ? <p className="muted">{m.logins.others.none}</p> : (
        <ul className="other-accounts">
          {names.map((u) => (
            <li key={u}><Link href={`/admin/users/${encodeURIComponent(u)}`}>@{u}</Link></li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** "← Sign-in history". */
export function LoginBack({ href }: { href: string }) {
  const { m } = useI18n();
  return (
    <nav className="login-back">
      <Link href={href}><Icon icon={faChevronLeft} /> {m.logins.back}</Link>
    </nav>
  );
}
