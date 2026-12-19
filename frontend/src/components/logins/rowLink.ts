"use client";

import { useRouter } from "next/navigation";
import type { MouseEvent } from "react";

/**
 * Props for a table row that opens `href` when clicked anywhere. The row's first cell also holds a
 * real link to the same place (keyboard, middle click, "open in new tab"); clicks on links and
 * buttons inside the row, and clicks that end a text selection, are left alone.
 */
export function useRowLink() {
  const router = useRouter();
  return (href: string) => ({
    className: "row-link",
    onClick: (e: MouseEvent<HTMLTableRowElement>) => {
      if ((e.target as Element).closest("a, button, input, select, textarea, label, summary")) return;
      if (window.getSelection()?.toString()) return;
      if (e.metaKey || e.ctrlKey) {
        window.open(href, "_blank", "noopener");
        return;
      }
      router.push(href);
    },
  });
}
