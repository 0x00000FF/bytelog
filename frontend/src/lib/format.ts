// Dates and numbers are formatted per language: see i18n/format.ts.

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n < 1024 ** 4) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  return `${(n / 1024 ** 4).toFixed(1)} TB`;
}

export const entryHref = (id: string) => `/e/${id}`;

export const categoryHref = (slug: string) => `/category/${encodeURIComponent(slug)}`;
