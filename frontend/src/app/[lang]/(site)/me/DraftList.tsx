"use client";

import Link from "next/link";
import { useState } from "react";
import { Icon, faFloppyDisk, faLock, faTrash } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { deleteDraft, type DraftSummary } from "@/lib/drafts";

function hrefOf(d: DraftSummary) {
  if (d.target === "new") return `/write?draft=${d.id}`;
  if (d.target === "guestbook") return "/guestbook";
  const [kind, id] = d.target.split(":");
  return kind === "edit" ? `/e/${id}/edit` : `/e/${id}`;
}

const kindOf = (d: DraftSummary) =>
  d.target === "new" ? "new" : d.target === "guestbook" ? "guestbook" : d.target.startsWith("edit:") ? "edit" : "reply";

export function DraftList({ drafts: initial }: { drafts: DraftSummary[] }) {
  const { m, dateTime } = useI18n();
  const [drafts, setDrafts] = useState(initial);
  if (drafts.length === 0) return null;
  return (
    <section className="drafts">
      <h2 className="side-title"><Icon icon={faFloppyDisk} /> {m.profile.drafts.title}</h2>
      <ul>
        {drafts.map((d) => (
          <li key={d.id}>
            <span className="badge">{m.profile.drafts.kinds[kindOf(d)]}</span>{" "}
            <Link href={hrefOf(d)}>{d.title || m.profile.drafts.untitled}</Link>{" "}
            {d.sealed && <Icon icon={faLock} className="muted" />}{" "}
            <time className="muted" dateTime={d.updatedAt}>{dateTime(d.updatedAt)}</time>
            <button type="button" className="icon-button" aria-label={m.profile.drafts.delete}
              onClick={async () => { await deleteDraft(d.id).catch(() => {}); setDrafts(drafts.filter((x) => x.id !== d.id)); }}>
              <Icon icon={faTrash} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
