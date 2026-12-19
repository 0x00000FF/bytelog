"use client";

import { useMemo } from "react";
import { useI18n } from "@/i18n/client";
import { sanitizeDoc } from "@/lib/doc/sanitize";
import { PlainText } from "../EntryParts";
import { DocView } from "./DocView";
import { useEmbedPolicy } from "./EmbedPolicy";

/**
 * A document rendered in the browser: protected posts once decrypted (their files carry keys and
 * are decrypted as they are shown). A body that isn't a document shows as plain text. `toc`: the
 * page's post (its headings make the table of contents).
 */
export function ClientDocView({ body, lang, toc = false }: { body: string; lang?: string; toc?: boolean }) {
  const { m, locale } = useI18n();
  const embeds = useEmbedPolicy();
  // Protected payloads never passed the server's checks: only well-formed parts render.
  const doc = useMemo(() => { try { return sanitizeDoc(JSON.parse(body)); } catch { return null; } }, [body]);
  if (!doc) return <PlainText text={body} lang={lang} />;
  return <DocView doc={doc} t={m.doc} locale={locale} lang={lang} embeds={embeds} toc={toc} />;
}
