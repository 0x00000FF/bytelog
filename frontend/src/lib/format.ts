// Fixed locale and time zone so server and client render identical text (no hydration mismatch).
const dateTime = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Seoul" });

export const formatDateTime = (iso: string) => dateTime.format(new Date(iso));

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const entryHref = (id: string) => `/e/${id}`;

export const categoryHref = (slug: string) => `/category/${encodeURIComponent(slug)}`;
