"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import type { Locale } from "@/i18n/config";
import { api } from "@/lib/api-client";
import { categoryHref, entryHref } from "@/lib/format";
import { accessHeaders } from "@/lib/access";
import { accessToken, openPayload } from "@/lib/protected-crypto";
import type { CommentOptions, Entry, EntryTranslation, Me, Protection, Thread, ThreadKey } from "@/lib/types";
import { GuestReply } from "./GuestReply";
import { CaptchaScope } from "./Captcha";
import { SignInOptions } from "./SignInOptions";
import { Composer } from "./Composer";
import { TagList } from "./EntryList";
import { Files, PlainText, References } from "./EntryParts";
import { EncryptedFiles, ProtectedContent, UnlockProvider, useUnlock } from "./Protected";
import { ClientDocView } from "./doc/ClientDocView";
import { ProtectedGate } from "./ProtectedGate";
import { ThemeSlots } from "./ThemeSlots";
import { AuthorLink } from "./Avatar";
import { VisibilityBadge } from "./VisibilityBadge";
import { DeletedReply } from "./DeletedReply";
import {
  Icon, faCircleExclamation, faClockRotateLeft, faFolder, faPen, faQuoteLeft, faReply, faRotateLeft, faSpinner, faTrash,
} from "./icons";
import { useConfirm } from "./ConfirmDialog";
import "@/styles/translate.css";
import "@/styles/categories.css";

const NO_OPTIONS: CommentOptions = { members: true, guests: false, providers: [] };

/**
 * `id`: the entry asked for (a locked thread answers a reply's permalink with its post).
 * `docViews`: the page's post document rendered on the server, by shown language ("" for the
 * original, else the translation's language); a document post without one renders here.
 */
export function ThreadView({ thread, me, options = NO_OPTIONS, id, docViews, template }: {
  thread: Thread; me: Me | null; options?: CommentOptions; id?: string; docViews?: Record<string, React.ReactNode>;
  /** The theme's markup of the post (lib/theme-regions), with the core's parts as slots. */
  template?: React.ReactNode;
}) {
  return (
    <UnlockProvider>
      <CaptchaScope config={options.captcha} place={thread.entry.kind === "guestbook" ? "guestbook" : "comments"}>
        <ThreadInner thread={thread} me={me} options={options} requestedId={id ?? thread.entry.id} docViews={docViews} template={template} />
      </CaptchaScope>
    </UnlockProvider>
  );
}

/**
 * The key replies in this thread are encrypted with, once a password known on the page opens the
 * post (or `unlock` is handed one that does). Null while the post is locked, or when it is not
 * protected (then replies are plain). `checking`: passwords known in this tab are still being tried.
 */
function useThreadKey(protection: Protection | null) {
  const { known, remember } = useUnlock();
  const [key, setKey] = useState<ThreadKey | null>(null);
  const [checked, setChecked] = useState<string[] | null>(null);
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
      if (live) setChecked(known);
    })();
    return () => { live = false; };
  }, [protection, known, key]);
  const unlock = useCallback((password: string) => {
    if (protection) setKey({ password, salt: protection.salt, iterations: protection.iterations });
    remember(password);
  }, [protection, remember]);
  const checking = !!protection && !key && known.length > 0 && checked !== known;
  return { key, checking, unlock };
}

/**
 * A protected post's replies come only with its access proof. Once the post is open, the thread is
 * asked for again with the proof, and again whenever the page's thread is refreshed. The author of
 * a post protected before there were proofs sets its proof here.
 */
function useOpenedThread(thread: Thread, key: ThreadKey | null, requestedId: string): Thread {
  const [opened, setOpened] = useState<Thread | null>(null);
  const postId = thread.entry.rootId ?? thread.entry.id;
  const { repliesLocked, accessUnset } = thread;

  useEffect(() => {
    if (!key || !repliesLocked) return;
    let live = true;
    void (async () => {
      try {
        const t = await api<Thread>(`/api/entries/${encodeURIComponent(requestedId)}`, { headers: await accessHeaders(key) });
        if (live) setOpened(t);
      } catch { /* stays locked */ }
    })();
    return () => { live = false; };
  }, [thread, repliesLocked, key, requestedId]);

  useEffect(() => {
    if (!key || !accessUnset) return;
    void (async () => {
      const token = await accessToken(key.password, key.salt, key.iterations);
      await api(`/api/entries/${encodeURIComponent(postId)}/access`, { method: "PUT", json: { accessToken: token } });
    })().catch(() => {});
  }, [key, accessUnset, postId]);

  if (!repliesLocked || !opened || (opened.entry.rootId ?? opened.entry.id) !== postId) return thread;
  // The page put the post's category path in; keep it.
  const categories = new Map([thread.entry, ...thread.ancestors].map((e) => [e.id, e.category]));
  const withPath = (e: Entry): Entry => ({ ...e, category: categories.get(e.id) ?? e.category });
  return { ...opened, entry: withPath(opened.entry), ancestors: opened.ancestors.map(withPath) };
}

interface ReplyKey {
  /** The post is protected but not opened yet: no replying until it is. */
  locked: boolean;
  key: ThreadKey | null;
}

function ThreadInner({ thread: given, me, options, requestedId, docViews, template }: {
  thread: Thread; me: Me | null; options: CommentOptions; requestedId: string; docViews?: Record<string, React.ReactNode>;
  template?: React.ReactNode;
}) {
  const { m, fmt } = useI18n();
  const givenPost = given.entry.parentId === null ? given.entry : given.ancestors[0];
  const lock = given.replyMustBeProtected ? givenPost?.protection ?? null : null;
  const { key: threadKey, checking, unlock } = useThreadKey(lock);
  const thread = useOpenedThread(given, threadKey, requestedId);
  // Opened from the password card: the post appears in its place, its title focused.
  const focusTitle = useRef(false);
  useEffect(() => {
    if (!threadKey || !focusTitle.current) return;
    focusTitle.current = false;
    const title = document.querySelector<HTMLElement>(".entry-page .entry-title");
    if (title) {
      title.tabIndex = -1;
      title.focus();
    }
  }, [threadKey]);
  const { entry, ancestors, replies, referencedBy, replyMustBeProtected, repliesLocked } = thread;
  const replyKey: ReplyKey = { locked: replyMustBeProtected && threadKey === null, key: threadKey };
  const children = new Map<string, Entry[]>();
  for (const r of replies) {
    const list = children.get(r.parentId!) ?? [];
    list.push(r);
    children.set(r.parentId!, list);
  }

  // A protected post shows only the password card until it is opened (nothing while the
  // passwords known in this tab are tried, so a remembered one goes straight to the post).
  if (lock && givenPost && !threadKey) {
    return checking ? null : (
      <ProtectedGate post={givenPost} onUnlock={(password) => { focusTitle.current = true; unlock(password); }} />
    );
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

      {/* Keyed: an opened reply permalink swaps the post for the reply, which decrypts on its own. */}
      <EntryArticle key={entry.id} entry={entry} isPage me={me} docViews={entry.id === given.entry.id ? docViews : undefined}
        template={entry.id === given.entry.id ? template : undefined} />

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

      {!repliesLocked && <section className="replies">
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
      </section>}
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
function EntryArticle({ entry, isPage = false, me, replyKey, guests = false, docViews, template }: {
  entry: Entry; isPage?: boolean; me: Me | null; replyKey?: ReplyKey; guests?: boolean; docViews?: Record<string, React.ReactNode>;
  template?: React.ReactNode;
}) {
  const { m, dateTime, errorText, locale } = useI18n();
  const confirm = useConfirm();
  const router = useRouter();
  const [replying, setReplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isRoot = entry.parentId === null;
  // A post's finished translations; the one in the page's language is shown first.
  const translations = isRoot && !entry.protection ? entry.translations ?? [] : [];
  const done = translations.filter((t) => t.status === "done" && t.lang !== entry.lang);
  const [shown, setShown] = useState<Locale | null>(() =>
    entry.lang !== locale && done.some((t) => t.lang === locale) ? locale : null);
  const current = done.find((t) => t.lang === shown) ?? null;

  if (entry.deleted) {
    return <DeletedReply entry={entry} me={me} />;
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
  const titleOf = (title: string | null | undefined, lang?: string) =>
    title && <TitleTag className="entry-title" lang={lang}>{isPage ? title : <Link href={entryHref(entry.id)}>{title}</Link>}</TitleTag>;
  const badge = (
    <VisibilityBadge visibility={!isRoot && entry.protection && entry.visibility === "public" ? "protected" : entry.visibility}
      publishAt={entry.publishAt} />
  );
  const header = (title: string | null | undefined, lang?: string, extra?: React.ReactNode) => (
    <header>
      {titleOf(title, lang)}
      {meta}
      {extra}
    </header>
  );
  const meta = (
      <div className="meta">
        {entry.category && (
          <span className="category-path">
            <Icon icon={faFolder} className="category-path-icon" />
            {entry.category.ancestors?.map((a) => (
              <span key={a.slug} className="category-path-step">
                <Link href={categoryHref(a.slug)} className="category-link ancestor-category">{a.name}</Link>
                <span className="crumb-sep" aria-hidden="true">/</span>
              </span>
            ))}
            <Link href={categoryHref(entry.category.slug)} className="category-link">{entry.category.name}</Link>
          </span>
        )}
        {entry.author && <AuthorLink author={entry.author} withAvatar />}
        <Link href={entryHref(entry.id)} className="permalink">
          <time dateTime={entry.createdAt}>{dateTime(entry.createdAt)}</time>
        </Link>
        {entry.updatedAt !== entry.createdAt && <span className="muted">{m.entry.edited}</span>}
        {entry.restored && <span className="badge badge-restored">{m.entry.restored}</span>}
        {badge}
      </div>
  );
  const shownLang = (current?.lang ?? entry.lang) || undefined;
  const translationBar = !entry.protection && (done.length > 0 || translations.some((t) => t.status !== "done"))
    && <TranslationBar entry={entry} done={done} shown={shown} onShow={setShown} />;
  const shownTitle = current ? current.title ?? entry.title : entry.title;
  const body = entry.protection ? (
    <ProtectedContent protection={entry.protection}>
      {(p) => (
        <>
          {!isRoot && header(p.title)}
          {(p as { format?: string }).format === "doc" ? <ClientDocView body={p.body} toc={isPage && isRoot} sealed /> : <PlainText text={p.body} />}
          <EncryptedFiles files={p.files} />
          <References refs={p.references} />
        </>
      )}
    </ProtectedContent>
  ) : (
    <>
      {entry.format === "doc"
        ? docViews?.[current?.lang ?? ""] ?? <ClientDocView body={current ? current.body : entry.body} lang={shownLang} toc={isPage && isRoot} />
        : <PlainText text={current ? current.body : entry.body} lang={shownLang} />}
      {/* A document's files are shown in it. */}
      {entry.format !== "doc" && <Files files={entry.files} />}
      <References refs={entry.references} />
    </>
  );
  const tags = !entry.parentId && <TagList tags={entry.tags} />;
  const actions = (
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
  );

  if (template && isPage && isRoot) {
    return (
      <article className="entry entry-page themed">
        <ThemeSlots slots={{
          title: titleOf(shownTitle, entry.protection ? undefined : shownLang), meta, badges: badge, translations: translationBar, body, tags, actions,
          author: entry.author && <AuthorLink author={entry.author} withAvatar />,
          category: entry.category && <Link href={categoryHref(entry.category.slug)} className="category-link">{entry.category.name}</Link>,
        }}>{template}</ThemeSlots>
      </article>
    );
  }

  return (
    <article className={`entry${isPage ? " entry-page" : " entry-reply"}`}>
      {entry.protection ? (
        <>
          {isRoot && header(entry.title)}
          {body}
        </>
      ) : (
        <>
          {header(shownTitle, shownLang, translationBar)}
          {body}
        </>
      )}
      {tags}
      {actions}
      {replying && replyKey && (me
        ? <ReplyBox parent={entry} replyKey={replyKey} startOpen onClose={() => setReplying(false)} />
        : <GuestReply parentId={entry.id} replyKey={replyKey} onDone={() => setReplying(false)} />)}
    </article>
  );
}

/**
 * A post's language switch (the original and each finished translation), and for its author and
 * admins the translations still on the way or failed.
 */
function TranslationBar({ entry, done, shown, onShow }: {
  entry: Entry; done: EntryTranslation[]; shown: Locale | null; onShow: (lang: Locale | null) => void;
}) {
  const { m, error: errorMessage, errorText, langName } = useI18n();
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waiting = (entry.translations ?? []).filter((t) => t.status !== "done");
  const pending = waiting.some((t) => t.status === "pending");

  // Pick up translations as they finish (for a few minutes).
  useEffect(() => {
    if (!pending) return;
    let n = 0;
    const timer = setInterval(() => {
      if (++n > 20) clearInterval(timer);
      else if (document.visibilityState === "visible") router.refresh();
    }, 15000);
    return () => clearInterval(timer);
  }, [pending, router]);

  const retry = async () => {
    setRetrying(true);
    setError(null);
    try {
      await api(`/api/entries/${entry.id}/translations/retry`, { method: "POST" });
      router.refresh();
    } catch (e) {
      setError(errorText(e, m.translate.retryFailed).join(" "));
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div className="translation-bar">
      {done.length > 0 && (
        <div className="segmented lang-switch" role="group" aria-label={m.translate.switcher}>
          <button type="button" className={shown === null ? "selected" : undefined} aria-pressed={shown === null} onClick={() => onShow(null)}>
            {entry.lang ? <><span lang={entry.lang}>{langName(entry.lang)}</span> <span className="original-mark">{m.translate.original}</span></> : m.translate.original}
          </button>
          {done.map((t) => (
            <button key={t.lang} type="button" lang={t.lang} className={shown === t.lang ? "selected" : undefined}
              aria-pressed={shown === t.lang} onClick={() => onShow(t.lang)}>
              {langName(t.lang)}
            </button>
          ))}
        </div>
      )}
      {waiting.map((t) => (
        <span key={t.lang} className={`translation-status ${t.status}`} title={t.error ? errorMessage(t.error) : undefined}>
          <Icon icon={t.status === "pending" ? faSpinner : faCircleExclamation} spin={t.status === "pending"} />
          <span lang={t.lang}>{langName(t.lang)}</span> · {m.translate.status[t.status as "pending" | "failed"]}
        </span>
      ))}
      {waiting.some((t) => t.status === "failed") && (
        <button type="button" className="link-button" onClick={retry} disabled={retrying}>
          <Icon icon={retrying ? faSpinner : faRotateLeft} spin={retrying} /> {m.translate.retry}
        </button>
      )}
      {error && <span className="error">{error}</span>}
    </div>
  );
}
