"use client";

import { useMemo } from "react";
import { useI18n } from "@/i18n/client";
import { sanitizeDoc } from "@/lib/doc/sanitize";
import { PlainText } from "../EntryParts";
import { DocView } from "./DocView";
import { useEmbedPolicy } from "./EmbedPolicy";

/**
 * A document rendered in the browser: protected posts once decrypted (their files carry keys and
 * are decrypted as they are shown). A body that isn't a document shows as plain text.
 */
export function ClientDocView({ body, lang }: { body: string; lang?: string }) {
  const { m, locale } = useI18n();
  const embeds = useEmbedPolicy();
  // Protected payloads never passed the server's checks: only well-formed parts render.
  const doc = useMemo(() => { try { return sanitizeDoc(JSON.parse(body)); } catch { return null; } }, [body]);
  if (!doc) return <PlainText text={body} lang={lang} />;
  return <DocView doc={doc} t={m.doc} locale={locale} lang={lang} embeds={embeds} />;
}
