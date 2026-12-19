import type { ImageExif } from "@/lib/doc/schema";

const trim = (n: number, digits: number) => String(Number(n.toFixed(digits)));

/** Exposure time as cameras show it: "1/250s" below a second, "2.5s" above. */
export function exposure(seconds: number): string {
  if (seconds >= 1) return `${trim(seconds, 1)}s`;
  const d = 1 / seconds;
  return `1/${d >= 10 ? Math.round(d) : trim(d, 1)}s`;
}

/** The camera's local time as recorded (no zone): formatted as such, the same on server and client. */
export function takenAt(iso: string, locale: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(iso);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m;
  const date = new Date(Date.UTC(+y, +mo - 1, +d, h ? +h : 0, mi ? +mi : 0));
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC", year: "numeric", month: "short", day: "numeric", ...(h ? { hour: "2-digit", minute: "2-digit" } : {}),
  }).format(date);
}

/** The lines shown under a photo: camera, lens, settings, date. */
export function exifItems(exif: ImageExif, locale: string): string[] {
  const out: string[] = [];
  const make = exif.make?.trim();
  const model = exif.model?.trim();
  const camera = model && make && model.toLowerCase().startsWith(make.toLowerCase().split(" ")[0]) ? model : [make, model].filter(Boolean).join(" ");
  if (camera) out.push(camera);
  if (exif.lens?.trim()) out.push(exif.lens.trim());
  const settings = [
    exif.focalLength ? `${trim(exif.focalLength, 1)}mm` : null,
    exif.fNumber ? `f/${trim(exif.fNumber, 1)}` : null,
    exif.exposureTime ? exposure(exif.exposureTime) : null,
    exif.iso ? `ISO ${Math.round(exif.iso)}` : null,
  ].filter(Boolean);
  if (settings.length) out.push(settings.join(" · "));
  const when = exif.takenAt ? takenAt(exif.takenAt, locale) : null;
  if (when) out.push(when);
  return out;
}

export function Exif({ exif, locale }: { exif: ImageExif; locale: string }) {
  const items = exifItems(exif, locale);
  if (items.length === 0) return null;
  return (
    <span className="doc-exif">
      {items.map((x, i) => <span key={i} className="doc-exif-item">{x}</span>)}
    </span>
  );
}
