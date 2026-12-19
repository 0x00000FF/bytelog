import type { Locale } from "./config";
import { formatDateTime, formatNumber, fmt, plur, type Plural } from "./format";
import type { Messages } from "./messages";

export interface I18n {
  locale: Locale;
  /** The language pack: `m.composer.publish`. */
  m: Messages;
  /** Fills `{name}` placeholders. */
  fmt: typeof fmt;
  /** Plural message for `n`: `plur(m.entry.replies, 3)`. */
  plur: (p: Plural, n: number, vars?: Record<string, string | number>) => string;
  dateTime: (iso: string) => string;
  num: (n: number) => string;
  /** An API error code ("code" or "code|arg|arg") in this language; unknown codes as they are. */
  error: (code: string) => string;
}

export function makeI18n(locale: Locale, m: Messages): I18n {
  const errors = m.errors as Record<string, string>;
  return {
    locale,
    m,
    fmt,
    plur: (p, n, vars) => plur(locale, p, n, vars),
    dateTime: (iso) => formatDateTime(locale, iso),
    num: (n) => formatNumber(locale, n),
    error: (code) => {
      const [key, ...args] = code.split("|");
      const template = errors[key];
      return template === undefined ? code : fmt(template, Object.fromEntries(args.map((a, i) => [String(i), a])));
    },
  };
}
