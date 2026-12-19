"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { categoryHref, entryHref } from "@/lib/format";
import { openPayload } from "@/lib/protected-crypto";
import type { CommentOptions, Entry, Me, Protection, Thread, ThreadKey } from "@/lib/types";
import { GuestReply } from "./GuestReply";
import { SignInOptions } from "./SignInOptions";
import { Composer } from "./Composer";
import { TagList } from "./EntryList";
import { Files, PlainText, References } from "./EntryParts";
import { EncryptedFiles, ProtectedContent, UnlockProvider, useUnlock } from "./Protected";
import { AuthorLink } from "./Avatar";
import { VisibilityBadge } from "./VisibilityBadge";
import { Icon, faClockRotateLeft, faFolder, faPen, faQuoteLeft, faReply, faTrash } from "./icons";
import { useConfirm } from "./ConfirmDialog";

const NO_OPTIONS: CommentOptions = { members: true, guests: false, providers: [] };

export function ThreadView({ thread, me, options = NO_OPTIONS }: { thread: Thread; me: Me | null; options?: CommentOptions }) {
  return (
    <UnlockProvider>
      <ThreadInner thread={thread} me={me} options={options} />
    </UnlockProvider>
  );
}

/**
 * The key replies in this thread are encrypted with, once a password known on the page opens the
 * post. Null while the post is locked, or when it is not protected (then replies are plain).
 */
function useThreadKey(protection: Protection | null): ThreadKey | null {
  const { known } = useUnlock();
  const [key, setKey] = useState<ThreadKey | null>(null);
  useEffect(() => {
    if (!protection || key) return;
    let live = true;
    void (async () => {
      for (const password of known) {
        try {
          await openPayload(password, protection);
          if (live) setKey({ password, salt: protection.salt, iterations: protection.iterations });
          return;
        } catch { /* not this one */ }
      }
    })();
    return () => { live = false; };
  }, [protection, known, key]);
  return key;
}

interface ReplyKey {
  /** The post is protected but not opened yet: no replying until it is. */
  locked: boolean;
  key: ThreadKey | null;
}

function ThreadInner({ thread, me, options }: { thread: Thread; me: Me | null; options: CommentOptions }) {
  const { m, fmt } = useI18n();
  const { entry, ancestors, replies, referencedBy, replyMustBeProtected } = thread;
  const post = entry.parentId === null ? entry : ancestors[0];
  const threadKey = useThreadKey(replyMustBeProtected ? post?.protection ?? null : null);
  const replyKey: ReplyKey = { locked: replyMustBeProtected && threadKey === null, key: threadKey };
  const children = new Map<string, Entry[]>();
  for (const r of replies) {
    const list = children.get(r.parentId!) ?? [];
    list.push(r);
    children.set(r.parentId!, list);
  }

  return (
    <>
      {ancestors.length > 0 && (
        <nav className="ancestors">
          {ancestors.map((a) => (
            <Link key={a.id} href={entryHref(a.id)} className="ancestor">
              <Icon icon={faReply} flip="horizontal" /> {a.deleted ? m.entry.deleted : a.title ?? fmt(m.entry.postBy, { name: a.author?.name ?? "" })}
            </Link>
          ))}
        </nav>
      )}

      <EntryArticle entry={entry} isPage me={me} />

      {referencedBy.length > 0 && (
        <section className="backlinks">
          <h3><Icon icon={faQuoteLeft} /> {m.entry.referencedBy}</h3>
          <ul>
            {referencedBy.map((b) => (
              <li key={b.id}><Link href={entryHref(b.id)}>{b.title ?? b.id}</Link></li>
            ))}
          </ul>
        </section>
      )}

      <section className="replies">
        <h2>{m.entry.comments} {replies.filter((r) => !r.deleted).length > 0 && <span className="muted">{replies.filter((r) => !r.deleted).length}</span>}</h2>
        {!entry.deleted && (me
          ? <ReplyBox parent={entry} replyKey={replyKey} startOpen />
          : (
            <>
              <SignInOptions options={options} returnUrl={`/e/${entry.id}`} />
              {options.guests && <GuestReply parentId={entry.id} replyKey={replyKey} />}
            </>
          ))}
        <ReplyTree parentId={entry.id} children_={children} me={me} replyKey={replyKey} guests={options.guests} />
      </section>
    </>
  );
}

function ReplyTree({ parentId, children_, me, replyKey, guests }: {
  parentId: string; children_: Map<string, Entry[]>; me: Me | null; replyKey: ReplyKey; guests: boolean;
}) {
  const list = children_.get(parentId);
  if (!list) return null;
  return (
    <ol className="reply-tree">
      {list.map((r) => (
        <li key={r.id} id={`e-${r.id}`}>
          <EntryArticle entry={r} me={me} guests={guests} replyKey={replyKey} />
          <ReplyTree parentId={r.id} children_={children_} me={me} guests={guests} replyKey={replyKey} />
        </li>
      ))}
    </ol>
  );
}

function ReplyBox({ parent, replyKey, startOpen = false, onClose }: {
  parent: Entry; replyKey: ReplyKey; startOpen?: boolean; onClose?: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(startOpen);
  const [key, setKey] = useState(0);
  if (!open || replyKey.locked) return null;
  return (
    <Composer
      key={`${key}-${replyKey.key ? "sealed" : "plain"}`}
      mode="create"
      parentId={parent.id}
      isRoot={false}
      compact
      threadKey={replyKey.key}
      onCancel={onClose ? () => { setOpen(false); onClose(); } : undefined}
      onDone={() => {
        setKey((k) => k + 1);
        if (onClose) { setOpen(false); onClose(); }
        router.refresh();
      }}
    />
  );
}

/** One entry — a post or a reply; they are the same thing and render the same way. */
function EntryArticle({ entry, isPage = false, me, replyKey, guests = false }: {
  entry: Entry; isPage?: boolean; me: Me | null; replyKey?: ReplyKey; guests?: boolean;
}) {
  const { m, dateTime, errorText } = useI18n();
  const confirm = useConfirm();
  const router = useRouter();
  const [replying, setReplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isRoot = entry.parentId === null;

  if (entry.deleted) {
    return <article className="entry deleted"><p className="muted">{m.entry.deletedNotice}</p></article>;
  }

  const remove = async () => {
    if (!(await confirm({ message: isRoot ? m.entry.confirmDeletePost : m.entry.confirmDeleteReply, confirmLabel: m.common.delete, danger: true }))) return;
    try {
      await api(`/api/entries/${entry.id}`, { method: "DELETE" });
      if (isPage) router.push(isRoot ? "/" : entryHref(entry.parentId!));
      router.refresh();
    } catch (e) {
      setError(errorText(e, m.common.deleteFailed).join(" "));
    }
  };

  const TitleTag = isPage ? "h1" : "h3";
  const header = (title: string | null | undefined) => (
    <header>
      {title && <TitleTag className="entry-title">{isPage ? title : <Link href={entryHref(entry.id)}>{title}</Link>}</TitleTag>}
      <div className="meta">
        {entry.category && (
          <Link href={categoryHref(entry.category.slug)} className="category-link">
            <Icon icon={faFolder} /> {entry.category.name}
          </Link>
        )}
        {entry.author && <AuthorLink author={entry.author} withAvatar />}
        <Link href={entryHref(entry.id)} className="permalink">
          <time dateTime={entry.createdAt}>{dateTime(entry.createdAt)}</time>
        </Link>
        {entry.updatedAt !== entry.createdAt && <span className="muted">{m.entry.edited}</span>}
        <VisibilityBadge visibility={!isRoot && entry.protection && entry.visibility === "public" ? "protected" : entry.visibility} />
      </div>
    </header>
  );

  return (
    <article className={`entry${isPage ? " entry-page" : " entry-reply"}`}>
      {entry.protection ? (
        <>
          {isRoot && header(entry.title)}
          <ProtectedContent protection={entry.protection}>
            {(p) => (
              <>
                {!isRoot && header(p.title)}
                <PlainText text={p.body} />
                <EncryptedFiles files={p.files} />
                <References refs={p.references} />
              </>
            )}
          </ProtectedContent>
        </>
      ) : (
        <>
          {header(entry.title)}
          <PlainText text={entry.body} />
          <Files files={entry.files} />
          <References refs={entry.references} />
        </>
      )}
      <TagList tags={entry.tags} />

      <footer className="entry-actions">
        {(me || guests) && !isPage && replyKey && !replyKey.locked && (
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
      {replying && replyKey && (me
        ? <ReplyBox parent={entry} replyKey={replyKey} startOpen onClose={() => setReplying(false)} />
        : <GuestReply parentId={entry.id} replyKey={replyKey} onDone={() => setReplying(false)} />)}
    </article>
  );
}
