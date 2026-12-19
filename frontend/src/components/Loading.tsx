"use client";

import { useI18n } from "@/i18n/client";
import { Icon, faSpinner } from "./icons";

/** Stands in for the part of a page whose data is still on its way. */
export function Loading({ inline = false }: { inline?: boolean }) {
  const { m } = useI18n();
  return (
    <div className={inline ? "loading inline" : "loading"} role="status" aria-label={m.common.loading}>
      <Icon icon={faSpinner} spin />
    </div>
  );
}
