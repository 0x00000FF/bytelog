// Dates and numbers are formatted per language: see i18n/format.ts.

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const entryHref = (id: string) => `/e/${id}`;

export const categoryHref = (slug: string) => `/category/${encodeURIComponent(slug)}`;
