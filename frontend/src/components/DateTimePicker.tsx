"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import { intlLocale } from "@/i18n/config";
import { SITE_TIME_ZONE, daysIn, fromWall, toWall, type WallTime } from "@/lib/site-time";
import { Icon, faCalendarDays, faChevronLeft, faChevronRight } from "./icons";
import { Select } from "./Select";

const pad = (n: number) => String(n).padStart(2, "0");
const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: pad(h), label: pad(h) }));
const MINUTES = Array.from({ length: 12 }, (_, i) => ({ value: pad(i * 5), label: pad(i * 5) }));

/**
 * A date and time in the site's time zone, picked from a month calendar and hour/minute lists
 * (not the browser's own picker).
 */
export function DateTimePicker({ value, onChange, label, future = false, className }: {
  value: Date;
  onChange: (value: Date) => void;
  /** Accessible name. */
  label: string;
  /** Only today and later days are choosable (today as of opening the calendar). */
  future?: boolean;
  className?: string;
}) {
  const { m, locale, dateTime } = useI18n();
  const t = m.common.datePicker;
  const id = useId();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const wall = toWall(value);
  const [shown, setShown] = useState({ year: wall.year, month: wall.month });
  const [floor, setFloor] = useState<WallTime | null>(null);
  const dayKey = (w: { year: number; month: number; day: number }) => w.year * 10000 + w.month * 100 + w.day;

  const intl = intlLocale(locale);
  const monthName = useMemo(
    () => new Intl.DateTimeFormat(intl, { year: "numeric", month: "long", timeZone: "UTC" }), [intl]);
  const weekdays = useMemo(() => {
    const f = new Intl.DateTimeFormat(intl, { weekday: "narrow", timeZone: "UTC" });
    return Array.from({ length: 7 }, (_, i) => f.format(new Date(Date.UTC(2023, 0, 1 + i))));   // 2023-01-01 is a Sunday
  }, [intl]);
  const dayLabel = useMemo(
    () => new Intl.DateTimeFormat(intl, { dateStyle: "full", timeZone: "UTC" }), [intl]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    panel.current?.querySelector<HTMLElement>("[aria-pressed=true], button.day:not(:disabled)")?.focus();
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const set = (patch: Partial<WallTime>) => onChange(fromWall({ ...wall, ...patch }));
  const step = (by: number) => setShown(({ year, month }) => {
    const m = month - 1 + by;
    return { year: year + Math.floor(m / 12), month: ((m % 12) + 12) % 12 + 1 };
  });
  const toggle = () => {
    if (!open) {
      setShown({ year: wall.year, month: wall.month });
      setFloor(future ? toWall(new Date()) : null);
    }
    setOpen(!open);
  };

  const first = new Date(Date.UTC(shown.year, shown.month - 1, 1)).getUTCDay();
  const count = daysIn(shown.year, shown.month);
  const cells: (number | null)[] = [...Array<null>(first).fill(null), ...Array.from({ length: count }, (_, i) => i + 1)];
  const canGoBack = !floor || shown.year * 12 + shown.month > floor.year * 12 + floor.month;

  return (
    <div ref={root} className={`datetime-picker${open ? " open" : ""}${className ? ` ${className}` : ""}`}
      onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); trigger.current?.focus(); } }}>
      <button ref={trigger} type="button" className="select-trigger datetime-trigger" aria-label={label}
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}>
        <Icon icon={faCalendarDays} className="muted" />
        <span className="select-value">{dateTime(value.toISOString())}</span>
      </button>
      {open && (
        <div ref={panel} id={id} className="datetime-panel" role="dialog" aria-label={label} data-time-zone={SITE_TIME_ZONE}>
          <div className="datetime-month">
            <button type="button" className="datetime-nav" onClick={() => step(-1)} disabled={!canGoBack} aria-label={t.prevMonth}>
              <Icon icon={faChevronLeft} />
            </button>
            <span aria-live="polite">{monthName.format(new Date(Date.UTC(shown.year, shown.month - 1, 1)))}</span>
            <button type="button" className="datetime-nav" onClick={() => step(1)} aria-label={t.nextMonth}>
              <Icon icon={faChevronRight} />
            </button>
          </div>
          <div className="datetime-days">
            {weekdays.map((w, i) => <span key={i} className="weekday" aria-hidden>{w}</span>)}
            {cells.map((d, i) => {
              if (d === null) return <span key={`_${i}`} />;
              const day = { year: shown.year, month: shown.month, day: d };
              const selected = dayKey(day) === dayKey(wall);
              return (
                <button key={d} type="button" className="day" aria-pressed={selected}
                  aria-label={dayLabel.format(new Date(Date.UTC(day.year, day.month - 1, d)))}
                  disabled={!!floor && dayKey(day) < dayKey(floor)}
                  onClick={() => set(day)}>
                  {d}
                </button>
              );
            })}
          </div>
          <div className="datetime-time">
            <Select label={t.hour} className="datetime-hour" value={pad(wall.hour)} options={HOURS}
              onChange={(h) => set({ hour: +h })} />
            <span aria-hidden>:</span>
            <Select label={t.minute} className="datetime-minute" value={pad(wall.minute - (wall.minute % 5))} options={MINUTES}
              onChange={(mi) => set({ minute: +mi })} />
          </div>
        </div>
      )}
    </div>
  );
}
