// Shapes returned by the ASP.NET API (camelCase JSON).

export type Visibility = "public" | "unlisted" | "protected" | "private";

export interface Author {
  username: string;
  /** Display name or username; for guests "이름(192.168.*.*)". */
  name: string;
  avatarUrl: string | null;
  kind: "member" | "sns" | "guest";
  provider: string | null;
}

export interface ProviderOption {
  key: string;
  name: string;
}

export interface CommentOptions {
  members: boolean;
  guests: boolean;
  providers: ProviderOption[];
  /** The guestbook is open (to the same people as comments). */
  guestbook?: boolean;
  /** The challenge guests answer, and where (null when none is asked). */
  captcha?: CaptchaConfig | null;
}

export interface CaptchaConfig {
  provider: "turnstile" | "hcaptcha" | "recaptcha";
  siteKey: string;
  /** Asked before commenting on posts. */
  comments: boolean;
  /** Asked before writing in the guestbook. */
  guestbook: boolean;
}

export interface Profile {
  username: string;
  name: string;
  displayName: string | null;
  bio: string | null;
  avatarUrl: string | null;
  joinedAt: string;
}

export interface FileInfo {
  id: string;
  name: string;
  contentType: string;
  size: number;
  encrypted: boolean;
  url: string;
}

export type ReferenceKind = "entry" | "web" | "publication";

/** Citation fields shared by server references and protected payloads. */
export interface CitationFields {
  authors?: string | null;
  title?: string | null;
  date?: string | null;
  publisher?: string | null;
  volume?: string | null;
  issue?: string | null;
  pageStart?: string | null;
  pageEnd?: string | null;
  doi?: string | null;
  url?: string | null;
}

export interface Reference extends CitationFields {
  kind: ReferenceKind;
  /** entry: the referenced entry (null when unavailable); title is then its title. */
  entryId: string | null;
  rootId: string | null;
  label: string | null;
  unavailable: boolean;
  deleted: boolean;
}

export interface Protection {
  kdf: "PBKDF2-SHA256";
  cipher: "AES-256-GCM";
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

export interface Entry {
  id: string;
  parentId: string | null;
  rootId: string | null;
  depth: number;
  visibility: Visibility;
  category: CategoryRef | null;
  title: string | null;
  body: string;
  author: Author | null;
  tags: string[];
  files: FileInfo[];
  references: Reference[];
  protection: Protection | null;
  deleted: boolean;
  canEdit: boolean;
  canDelete: boolean;
  createdAt: string;
  updatedAt: string;
  revision: number;
  /** Posts: the language written in (null for older posts and replies). */
  lang: string | null;
  /** Posts: languages the author asked to translate into. */
  translateTo: string[] | null;
  /** Posts: translations; readers get finished ones, the author also pending/failed ones. */
  translations: EntryTranslation[] | null;
  /** "doc": the body is a post document's JSON (lib/doc/schema.ts); "text" (the default): plain text. */
  format?: BodyFormat;
  thumbnail?: Thumbnail | null;
  /** What the entry's thread is: a post with its comments, or a guestbook entry with its replies. */
  kind?: EntryKind;
  /** A private post scheduled to go public then. */
  publishAt?: string | null;
  /** A deleted reply: withdrawn by its author (its mark stays) or removed by an admin; null for older ones. */
  deletedBy?: "author" | "admin" | null;
  /** An admin brought the reply back after it was deleted. */
  restored?: boolean;
}

export type BodyFormat = "text" | "doc";

export type EntryKind = "post" | "guestbook";

/** A guestbook entry and its replies (flat, oldest first). */
export interface GuestbookItem {
  entry: Entry;
  replies: Entry[];
  /** A private entry the viewer may not read: who wrote it and when, nothing else. */
  locked: boolean;
}

export interface EntryTranslation {
  lang: string;
  title: string | null;
  body: string;
  status: "pending" | "done" | "failed";
  error: string | null;
  /** A document's translation is a document. */
  format?: BodyFormat;
}

/** The key replies in a protected post's thread are encrypted with: the post's password, salt and iterations. */
export interface ThreadKey {
  password: string;
  salt: string;
  iterations: number;
}

/** One reply re-encoded by the post's author when the post's protection changes. */
export interface ReplyRewriteInput extends Omit<EntryInput, "parentId" | "category"> {
  id: string;
  revision: number;
}

export interface EntrySummary {
  id: string;
  visibility: Visibility;
  category: CategoryRef | null;
  title: string;
  excerpt: string;
  author: Author;
  tags: string[];
  /** Null for a protected post, unless the viewer is its author or an admin. */
  replyCount: number | null;
  createdAt: string;
  updatedAt: string;
  /** The language the post was written in. */
  lang?: string | null;
  /** Title and excerpt are a translation into the requested language. */
  translated?: boolean;
  format?: BodyFormat;
  /** A document post's thumbnail (never for protected or text posts). */
  thumbnail?: Thumbnail | null;
  /** A private post scheduled to go public then. */
  publishAt?: string | null;
}

/** A post's list thumbnail: its picked image, or a video's poster (`video`). */
export interface Thumbnail {
  url: string;
  width: number;
  height: number;
  alt: string;
  video: boolean;
  /** "image" / "video": a photo or video post (only that one medium). */
  shape: "text" | "image" | "video" | "empty";
  images: number;
}

export interface CategoryRef {
  slug: string;
  name: string;
  /** Filled in by pages that show the full path: the category's ancestors, top level first. */
  ancestors?: CategoryRef[];
}

export interface RevisionSummary {
  revision: number;
  createdAt: string;
  editor: string;
  current: boolean;
}

export interface Revision extends RevisionSummary {
  visibility: Visibility;
  category: string | null;
  title: string | null;
  body: string;
  tags: string[];
  files: FileInfo[];
  references: Reference[];
  protection: Protection | null;
  format?: BodyFormat;
}

/** `GET /api/categories`: the whole tree, each category right before its children. */
export interface Category extends CategoryRef {
  id: number;
  /** Null for a top-level category. */
  parentId: number | null;
  /** 0-based order among siblings. */
  position: number;
  /** Level in the tree; top level is 1. */
  depth: number;
  /** Listed posts in the category itself. */
  postCount: number;
  /** Listed posts in the category and its descendants. */
  totalPostCount: number;
}

export interface SearchHit {
  id: string;
  rootId: string | null;
  isReply: boolean;
  visibility: Visibility;
  category: CategoryRef | null;
  /** The entry's title, or the thread's title for a reply. */
  title: string;
  snippet: string;
  author: Author;
  tags: string[];
  createdAt: string;
  thumbnail?: Thumbnail | null;
}

export interface Backlink {
  id: string;
  rootId: string | null;
  title: string | null;
}

export interface Thread {
  entry: Entry;
  ancestors: Entry[];
  replies: Entry[];
  referencedBy: Backlink[];
  /** The thread's post is protected: replies are encrypted with its key. */
  replyMustBeProtected: boolean;
  /**
   * The post is protected and the request carried no valid access proof: no replies at all (a
   * reply's permalink answers with the post). Fetching again with the proof lists them.
   */
  repliesLocked?: boolean;
  /** For the post's author: the post has no access proof yet (protected before there were any). */
  accessUnset?: boolean;
}

export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export interface Me {
  username: string;
  isAdmin: boolean;
  name?: string | null;
  avatarUrl?: string | null;
  /** The site requires a confirmed email address and this account has none yet. */
  mustVerifyEmail?: boolean;
}

export interface AuthState {
  registrationOpen: boolean;
  user: Me | null;
}

export interface ReferenceInput extends CitationFields {
  kind: ReferenceKind;
  entryId?: string;
  label?: string;
}

export interface EntryInput {
  parentId?: string;
  visibility: Visibility;
  /** Category slug; posts only. */
  category?: string;
  title?: string;
  body?: string;
  tags?: string[];
  fileIds?: string[];
  references?: ReferenceInput[];
  /** Posts: "doc" when `body` is a post document's JSON (default "text"). */
  format?: BodyFormat;
  /** `accessToken`: posts only (see lib/access.ts). */
  protection?: { iterations: number; salt: string; iv: string; ciphertext: string; accessToken?: string };
  /** Posts saved as private: when they go public (ISO time). */
  publishAt?: string;
  /** Editing a private post into a visible one: date it now. */
  republish?: boolean;
}

/** RFC 9457 problem details, as ASP.NET returns them. */
export interface Problem {
  title?: string;
  detail?: string;
  status?: number;
  errors?: Record<string, string[]>;
  retryAfterSeconds?: number;
}
