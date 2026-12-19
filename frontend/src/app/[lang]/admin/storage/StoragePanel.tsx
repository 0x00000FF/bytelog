"use client";

import { useCallback, useEffect, useState } from "react";
import { Loading } from "@/components/Loading";
import { Icon, faCircleExclamation, faDatabase, faHardDrive } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { formatBytes } from "@/lib/format";
import "@/components/charts/charts.css";
import "@/styles/storage.css";
import { BackupSection, EventList, type AdminEvent } from "./BackupSection";
import { UninstallSection } from "./UninstallSection";

interface Part { bytes: number; count?: number | null }

export interface StorageInfo {
  disk: { path: string; mount: string; device: string | null; format: string | null; totalBytes: number; availableBytes: number };
  usage: { uploads: Part; siteIcon: Part; geoIp: Part; total: number };
  database: { name: string; host: string; bytes: number; thumbnails: number; linkPreviews: number; codeEmbeds: number };
}

const pct = (n: number, of: number) => (of > 0 ? Math.max(0, Math.min(100, (n / of) * 100)) : 0);
const share = (n: number, of: number) => {
  const p = pct(n, of);
  return p > 0 && p < 0.1 ? "<0.1%" : `${p.toFixed(1)}%`;
};

/** One horizontal bar: bytelog's share, everything else on the disk, and what is still free. */
function DiskBar({ info }: { info: StorageInfo }) {
  const { m } = useI18n();
  const t = m.storage;
  const { totalBytes: total, availableBytes: free } = info.disk;
  const ours = Math.min(info.usage.total, Math.max(0, total - free));
  const other = Math.max(0, total - free - ours);
  const parts = [
    { key: "bytelog", label: t.bytelog, bytes: ours },
    { key: "other", label: t.other, bytes: other },
    { key: "free", label: t.free, bytes: free },
  ];
  return (
    <figure className="viz-root storage-meter">
      <div className="storage-bar" role="img"
        aria-label={`${t.chart}: ${parts.map((p) => `${p.label} ${formatBytes(p.bytes)}`).join(", ")} / ${t.total} ${formatBytes(total)}`}>
        {parts.map((p) => (
          <span key={p.key} className={`storage-seg ${p.key}`} style={{ width: `${pct(p.bytes, total)}%` }} />
        ))}
      </div>
      <figcaption className="storage-legend">
        {parts.map((p) => (
          <span key={p.key} className="storage-key">
            <i className={`storage-swatch ${p.key}`} aria-hidden="true" />
            <span>{p.label}</span>
            <strong>{formatBytes(p.bytes)}</strong>
            <span className="muted">{share(p.bytes, total)}</span>
          </span>
        ))}
        <span className="storage-key storage-total">
          <span>{t.total}</span>
          <strong>{formatBytes(total)}</strong>
        </span>
      </figcaption>
    </figure>
  );
}

function Rows({ rows }: { rows: { label: string; bytes: number; note?: string }[] }) {
  return (
    <ul className="setting-rows storage-rows">
      {rows.map((r) => (
        <li key={r.label}>
          <span>{r.label}</span>
          {r.note && <span className="muted">{r.note}</span>}
          <strong>{formatBytes(r.bytes)}</strong>
        </li>
      ))}
    </ul>
  );
}

export function StoragePanel() {
  const { m, plur } = useI18n();
  const t = m.storage;
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [events, setEvents] = useState<AdminEvent[] | null>(null);
  const loadEvents = useCallback(() => {
    api<AdminEvent[]>("/api/admin/events?limit=20").then(setEvents, () => setEvents([]));
  }, []);

  useEffect(() => {
    api<StorageInfo>("/api/admin/storage").then(setInfo, () => setFailed(true));
    loadEvents();
  }, [loadEvents]);

  if (failed) return <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>;
  if (!info) return <Loading />;
  const { disk, usage, database: db } = info;
  const caches = db.thumbnails + db.linkPreviews + db.codeEmbeds;
  return (
    <div className="settings-list storage">
      <section>
        <h2><Icon icon={faHardDrive} /> {t.disk}</h2>
        <dl className="storage-facts">
          <div><dt>{t.mount}</dt><dd><code>{disk.mount}</code></dd></div>
          {disk.device && <div><dt>{t.device}</dt><dd><code>{disk.device}</code>{disk.format && <span className="muted"> · {disk.format}</span>}</dd></div>}
        </dl>
        <DiskBar info={info} />
      </section>
      <section>
        <h2>{t.usage}</h2>
        <Rows rows={[
          { label: t.uploads, bytes: usage.uploads.bytes, note: plur(t.files, usage.uploads.count ?? 0) },
          { label: t.siteIcon, bytes: usage.siteIcon.bytes },
          { label: t.geoIp, bytes: usage.geoIp.bytes },
        ]} />
      </section>
      <section>
        <h2><Icon icon={faDatabase} /> {t.database}</h2>
        <dl className="storage-facts">
          <div><dt>{t.database}</dt><dd><code>{db.name}</code> <span className="muted">· {db.host}</span></dd></div>
          <div><dt>{t.databaseSize}</dt><dd><strong>{formatBytes(db.bytes)}</strong></dd></div>
        </dl>
        <Rows rows={[
          { label: t.thumbnails, bytes: db.thumbnails },
          { label: t.linkPreviews, bytes: db.linkPreviews },
          { label: t.codeEmbeds, bytes: db.codeEmbeds },
          { label: t.rest, bytes: Math.max(0, db.bytes - caches) },
        ]} />
      </section>
      <BackupSection onRecorded={loadEvents} />
      <EventList events={events} />
      <UninstallSection onBackupFirst={() => {
        const input = document.querySelector<HTMLInputElement>('.backup-form input[name="backup-password"]');
        input?.scrollIntoView({ behavior: "smooth", block: "center" });
        input?.focus({ preventScroll: true });
      }} />
    </div>
  );
}
