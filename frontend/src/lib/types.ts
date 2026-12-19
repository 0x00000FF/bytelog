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
  lang: "ko" | "en" | "ja" | null;
  /** Posts: languages the author asked to translate into. */
  translateTo: ("ko" | "en" | "ja")[] | null;
  /** Posts: translations; readers get finished ones, the author also pending/failed ones. */
  translations: EntryTranslation[] | null;
}

export interface EntryTranslation {
  lang: "ko" | "en" | "ja";
  title: string | null;
  body: string;
  status: "pending" | "done" | "failed";
  error: string | null;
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
  replyCount: number;
  createdAt: string;
  updatedAt: string;
  /** The language the post was written in. */
  lang?: "ko" | "en" | "ja" | null;
  /** Title and excerpt are a translation into the requested language. */
  translated?: boolean;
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
  setupRequired: boolean;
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
  protection?: { iterations: number; salt: string; iv: string; ciphertext: string };
}

/** RFC 9457 problem details, as ASP.NET returns them. */
export interface Problem {
  title?: string;
  detail?: string;
  status?: number;
  errors?: Record<string, string[]>;
  retryAfterSeconds?: number;
}
