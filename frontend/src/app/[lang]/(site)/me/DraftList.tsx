"use client";

import Link from "next/link";
import { useState } from "react";
import { Icon, faFloppyDisk, faLock, faTrash } from "@/components/icons";
import { deleteDraft, type DraftSummary } from "@/lib/drafts";
import { formatDateTime } from "@/lib/format";

function hrefOf(d: DraftSummary) {
  if (d.target === "new") return `/write?draft=${d.id}`;
  const [kind, id] = d.target.split(":");
  return kind === "edit" ? `/e/${id}/edit` : `/e/${id}`;
}

const kindOf = (d: DraftSummary) => (d.target === "new" ? "새 글" : d.target.startsWith("edit:") ? "수정" : "댓글");

export function DraftList({ drafts: initial }: { drafts: DraftSummary[] }) {
  const [drafts, setDrafts] = useState(initial);
  if (drafts.length === 0) return null;
  return (
    <section className="drafts">
      <h2 className="side-title"><Icon icon={faFloppyDisk} /> 임시저장</h2>
      <ul>
        {drafts.map((d) => (
          <li key={d.id}>
            <span className="badge">{kindOf(d)}</span>{" "}
            <Link href={hrefOf(d)}>{d.title || "제목 없음"}</Link>{" "}
            {d.sealed && <Icon icon={faLock} className="muted" />}{" "}
            <time className="muted" dateTime={d.updatedAt}>{formatDateTime(d.updatedAt)}</time>
            <button type="button" className="icon-button" aria-label="임시저장 삭제"
              onClick={async () => { await deleteDraft(d.id).catch(() => {}); setDrafts(drafts.filter((x) => x.id !== d.id)); }}>
              <Icon icon={faTrash} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
