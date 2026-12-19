"use client";

import { useI18n } from "@/i18n/client";
import { Icon, faCircleExclamation, faSpinner } from "../../icons";

/** Loading spinner or failure line inside an opened preview. */
/** `failed: "hash"`: the decrypted bytes are not the file the author attached. */
export function PreviewStatus({ failed = false }: { failed?: boolean | "hash" }) {
  const { m } = useI18n();
  return failed
    ? <p className="doc-file-status error"><Icon icon={faCircleExclamation} /> {failed === "hash" ? m.doc.hashMismatch : m.fileCard.loadFailed}</p>
    : <p className="doc-file-status muted" role="status"><Icon icon={faSpinner} spin /> {m.fileCard.loading}</p>;
}
