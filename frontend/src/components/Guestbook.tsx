"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { entryHref } from "@/lib/format";
import { parseDoc } from "@/lib/doc/parse";
import type { CommentOptions, Entry, GuestbookItem, Me, Page } from "@/lib/types";
import { AuthorLink } from "./Avatar";
import { useConfirm } from "./ConfirmDialog";
import { ClientDocView } from "./doc/ClientDocView";
import { GuestbookComposer } from "./GuestbookComposer";
import { SignInOptions } from "./SignInOptions";
import { VisibilityBadge } from "./VisibilityBadge";
import { DeletedReply } from "./DeletedReply";
import { CaptchaScope } from "./Captcha";
import { Icon, faChevronLeft, faChevronRight, faClockRotateLeft, faLock, faPen, faReply, faTrash } from "./icons";
import "@/styles/guestbook.css";

/** Who may write here: anyone signed in (the server checks the comment settings), guests when allowed. */
const mayWrite = (me: Me | null, options: CommentOptions) => !!me || options.guests;

/** The guestbook page's writing area and its entries, a page at a time. */
export function GuestbookPage({ data, me, options }: { data: Page<GuestbookItem>; me: Me | null; options: CommentOptions }) {
  const { m } = useI18n();
  const router = useRouter();
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const href = (p: number) => (p === 1 ? "/guestbook" : `/guestbook?page=${p}`);
  return (
    <CaptchaScope config={options.captcha} place="guestbook">
      <section className="guestbook-write">
        {me
          ? <GuestbookComposer mode="create" onDone={() => router.refresh()} />
          : (
            <>
              <SignInOptions options={options} returnUrl="/guestbook" />
              {options.guests && <GuestbookComposer mode="create" guest onDone={() => router.refresh()} />}
            </>
          )}
      </section>
      {data.items.length === 0
        ? <p className="empty">{m.pages.guestbook.empty}</p>
        : (
          <ol className="guestbook-list">
            {data.items.map((item) => <GuestbookThread key={item.entry.id} item={item} me={me} options={options} />)}
          </ol>
        )}
      {pages > 1 && (
        <nav className="pager">
          {data.page > 1 ? <Link href={href(data.page - 1)}><Icon icon={faChevronLeft} /> {m.common.previous}</Link> : <span />}
          <span className="muted">{data.page} / {pages}</span>
          {data.page < pages ? <Link href={href(data.page + 1)}>{m.common.next} <Icon icon={faChevronRight} /></Link> : <span />}
        </nav>
      )}
    </CaptchaScope>
  );
}

/** One guestbook entry with its replies; a private one the viewer may not read shows only who and when. */
export function GuestbookThread({ item, me, options, standalone = false }: {
  item: GuestbookItem; me: Me | null; options: CommentOptions;
  /** On the entry's own page (deleting it leads back to the guestbook). */
  standalone?: boolean;
}) {
  const children = new Map<string, Entry[]>();
  for (const r of item.replies) {
    const list = children.get(r.parentId!) ?? [];
    list.push(r);
    children.set(r.parentId!, list);
  }
  const Tag = standalone ? "div" : "li";
  return (
    <Tag className="guestbook-thread" id={`e-${item.entry.id}`}>
      <CaptchaScope config={options.captcha} place="guestbook">
        <GuestbookEntry entry={item.entry} locked={item.locked} me={me} options={options} standalone={standalone} />
        {!item.locked && <Replies parentId={item.entry.id} children_={children} me={me} options={options} />}
      </CaptchaScope>
    </Tag>
  );
}

function Replies({ parentId, children_, me, options }: {
  parentId: string; children_: Map<string, Entry[]>; me: Me | null; options: CommentOptions;
}) {
  const list = children_.get(parentId);
  if (!list) return null;
  return (
    <ol className="reply-tree guestbook-replies">
      {list.map((r) => (
        <li key={r.id} id={`e-${r.id}`}>
          <GuestbookEntry entry={r} me={me} options={options} />
          <Replies parentId={r.id} children_={children_} me={me} options={options} />
        </li>
      ))}
    </ol>
  );
}

function GuestbookEntry({ entry, locked = false, me, options, standalone = false }: {
  entry: Entry; locked?: boolean; me: Me | null; options: CommentOptions; standalone?: boolean;
}) {
  const { m, dateTime, errorText } = useI18n();
  const confirm = useConfirm();
  const router = useRouter();
  const [replying, setReplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isRoot = entry.parentId === null;

  if (entry.deleted) {
    return <DeletedReply entry={entry} me={me} className="entry guestbook-entry" />;
  }

  const remove = async () => {
    const message = isRoot ? m.pages.guestbook.confirmDelete : m.entry.confirmDeleteReply;
    if (!(await confirm({ message, confirmLabel: m.common.delete, danger: true }))) return;
    try {
      await api(`/api/entries/${entry.id}`, { method: "DELETE" });
      if (standalone && isRoot) router.push("/guestbook");
      router.refresh();
    } catch (e) {
      setError(errorText(e, m.common.deleteFailed).join(" "));
    }
  };

  return (
    <article className={`entry guestbook-entry${isRoot ? "" : " entry-reply"}${locked ? " locked" : ""}`}>
      <header>
        <div className="meta">
          {entry.author && <AuthorLink author={entry.author} withAvatar />}
          {locked
            ? <time dateTime={entry.createdAt}>{dateTime(entry.createdAt)}</time>
            : <Link href={entryHref(entry.id)} className="permalink"><time dateTime={entry.createdAt}>{dateTime(entry.createdAt)}</time></Link>}
          {!locked && entry.updatedAt !== entry.createdAt && <span className="muted">{m.entry.edited}</span>}
          {entry.restored && <span className="badge badge-restored">{m.entry.restored}</span>}
          <VisibilityBadge visibility={entry.visibility} />
        </div>
      </header>
      {locked
        ? <p className="guestbook-secret"><Icon icon={faLock} /> {m.pages.guestbook.secret}</p>
        : <GuestbookBody entry={entry} />}
      {!locked && (
        <footer className="entry-actions">
          {mayWrite(me, options) && (
            <button type="button" className="link-button" onClick={() => setReplying((r) => !r)}>
              <Icon icon={faReply} /> {m.entry.reply}
            </button>
          )}
          {entry.canEdit && (
            <>
              <Link href={`/e/${entry.id}/edit`} className="link-button"><Icon icon={faPen} /> {m.common.edit}</Link>
              <Link href={`/e/${entry.id}/history`} className="link-button"><Icon icon={faClockRotateLeft} /> {m.entry.history}</Link>
            </>
          )}
          {entry.canDelete && (
            <button type="button" className="link-button danger" onClick={remove}><Icon icon={faTrash} /> {m.common.delete}</button>
          )}
          {error && <span className="error">{error}</span>}
        </footer>
      )}
      {replying && (
        <GuestbookComposer mode="create" parentId={entry.id} guest={!me} compact
          onCancel={() => setReplying(false)}
          onDone={() => { setReplying(false); router.refresh(); }} />
      )}
    </article>
  );
}

/** A guestbook entry's paragraphs and pictures (the pictures open in the lightbox). */
function GuestbookBody({ entry }: { entry: Entry }) {
  return entry.format === "doc" && parseDoc(entry.body)
    ? <div className="guestbook-body"><ClientDocView body={entry.body} /></div>
    : <div className="guestbook-body plain">{entry.body}</div>;
}
