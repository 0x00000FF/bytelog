"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, ApiError } from "@/lib/api-client";
import { categoryHref, entryHref, formatDateTime } from "@/lib/format";
import type { CommentOptions, Entry, Me, Thread } from "@/lib/types";
import { GuestReply } from "./GuestReply";
import { SignInOptions } from "./SignInOptions";
import { Composer } from "./Composer";
import { TagList } from "./EntryList";
import { Files, PlainText, References } from "./EntryParts";
import { EncryptedFiles, ProtectedContent, UnlockProvider, useUnlock } from "./Protected";
import { AuthorLink } from "./Avatar";
import { VisibilityBadge } from "./VisibilityBadge";
import { Icon, faClockRotateLeft, faFolder, faPen, faQuoteLeft, faReply, faTrash } from "./icons";

const NO_OPTIONS: CommentOptions = { members: true, guests: false, providers: [] };

export function ThreadView({ thread, me, options = NO_OPTIONS }: { thread: Thread; me: Me | null; options?: CommentOptions }) {
  return (
    <UnlockProvider>
      <ThreadInner thread={thread} me={me} options={options} />
    </UnlockProvider>
  );
}

function ThreadInner({ thread, me, options }: { thread: Thread; me: Me | null; options: CommentOptions }) {
  const { entry, ancestors, replies, referencedBy, replyMustBeProtected } = thread;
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
              <Icon icon={faReply} flip="horizontal" /> {a.deleted ? "삭제된 엔트리" : a.title ?? `${a.author?.name ?? ""}의 글`}
            </Link>
          ))}
        </nav>
      )}

      <EntryArticle entry={entry} isPage me={me} />

      {referencedBy.length > 0 && (
        <section className="backlinks">
          <h3><Icon icon={faQuoteLeft} /> 이 엔트리를 참조한 글</h3>
          <ul>
            {referencedBy.map((b) => (
              <li key={b.id}><Link href={entryHref(b.id)}>{b.title ?? b.id}</Link></li>
            ))}
          </ul>
        </section>
      )}

      <section className="replies">
        <h2>댓글 {replies.filter((r) => !r.deleted).length > 0 && <span className="muted">{replies.filter((r) => !r.deleted).length}</span>}</h2>
        {!entry.deleted && (me
          ? <ReplyBox parent={entry} protectedThread={replyMustBeProtected} startOpen />
          : (
            <>
              <SignInOptions options={options} returnUrl={`/e/${entry.id}`} />
              {options.guests && <GuestReply parentId={entry.id} protectedThread={replyMustBeProtected} />}
            </>
          ))}
        <ReplyTree parentId={entry.id} children_={children} me={me} protectedThread={replyMustBeProtected} guests={options.guests} />
      </section>
    </>
  );
}

function ReplyTree({ parentId, children_, me, protectedThread, guests }: {
  parentId: string; children_: Map<string, Entry[]>; me: Me | null; protectedThread: boolean; guests: boolean;
}) {
  const list = children_.get(parentId);
  if (!list) return null;
  return (
    <ol className="reply-tree">
      {list.map((r) => (
        <li key={r.id} id={`e-${r.id}`}>
          <EntryArticle entry={r} me={me} guests={guests} protectedThread={protectedThread || r.visibility === "protected"} />
          <ReplyTree parentId={r.id} children_={children_} me={me} guests={guests} protectedThread={protectedThread || r.visibility === "protected"} />
        </li>
      ))}
    </ol>
  );
}

function ReplyBox({ parent, protectedThread, startOpen = false, onClose }: {
  parent: Entry; protectedThread: boolean; startOpen?: boolean; onClose?: () => void;
}) {
  const router = useRouter();
  const { known } = useUnlock();
  const [open, setOpen] = useState(startOpen);
  const [key, setKey] = useState(0);
  if (!open) return null;
  return (
    <Composer
      key={key}
      mode="create"
      parentId={parent.id}
      isRoot={false}
      compact
      protectedThread={protectedThread}
      defaultPassword={protectedThread ? known[0] : undefined}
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
function EntryArticle({ entry, isPage = false, me, protectedThread = false, guests = false }: {
  entry: Entry; isPage?: boolean; me: Me | null; protectedThread?: boolean; guests?: boolean;
}) {
  const router = useRouter();
  const [replying, setReplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isRoot = entry.parentId === null;

  if (entry.deleted) {
    return <article className="entry deleted"><p className="muted">삭제된 엔트리입니다.</p></article>;
  }

  const remove = async () => {
    if (!confirm(isRoot ? "이 글을 삭제할까요? 댓글은 남습니다." : "이 댓글을 삭제할까요?")) return;
    try {
      await api(`/api/entries/${entry.id}`, { method: "DELETE" });
      if (isPage) router.push(isRoot ? "/" : entryHref(entry.parentId!));
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "삭제하지 못했습니다.");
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
          <time dateTime={entry.createdAt}>{formatDateTime(entry.createdAt)}</time>
        </Link>
        {entry.updatedAt !== entry.createdAt && <span className="muted">(수정됨)</span>}
        <VisibilityBadge visibility={entry.visibility} />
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
        {(me || guests) && !isPage && (
          <button type="button" className="link-button" onClick={() => setReplying((r) => !r)}>
            <Icon icon={faReply} /> 답글
          </button>
        )}
        {entry.canEdit && (
          <>
            <Link href={`/e/${entry.id}/edit`} className="link-button"><Icon icon={faPen} /> 수정</Link>
            <Link href={`/e/${entry.id}/history`} className="link-button"><Icon icon={faClockRotateLeft} /> 기록</Link>
          </>
        )}
        {entry.canDelete && (
          <button type="button" className="link-button danger" onClick={remove}><Icon icon={faTrash} /> 삭제</button>
        )}
        {error && <span className="error">{error}</span>}
      </footer>
      {replying && (me
        ? <ReplyBox parent={entry} protectedThread={protectedThread} startOpen onClose={() => setReplying(false)} />
        : <GuestReply parentId={entry.id} protectedThread={protectedThread} onDone={() => setReplying(false)} />)}
    </article>
  );
}
