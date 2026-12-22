/**
 * What the editor may make where: the admin turns each built-in feature and each plugin on or off
 * for posts, comments and the guestbook (GET /api/editor/features). Paragraphs, line breaks and text
 * are always there. The API checks every saved document against the same lists; the editor only
 * offers what they allow.
 */

export const EDITOR_CONTEXTS = ["post", "comment", "guestbook"] as const;
export type EditorContext = (typeof EDITOR_CONTEXTS)[number];

export const BLOCK_FEATURES = ["heading", "list", "quote", "divider", "code", "embed", "table", "math", "image", "video", "file", "linkCard"] as const;
export const INLINE_FEATURES = ["bold", "italic", "underline", "strike", "inlineCode", "link", "cite", "note"] as const;
export const LAYOUT_FEATURES = ["columns", "caption"] as const;
export const BUILTIN_FEATURES = [...BLOCK_FEATURES, ...INLINE_FEATURES, ...LAYOUT_FEATURES] as const;
export type BuiltinFeature = (typeof BUILTIN_FEATURES)[number];

export type Features = ReadonlySet<string>;
export type FeatureMap = Record<EditorContext, Features>;

/** Until the API answers: what the server assumes when nothing was saved. */
export const DEFAULT_FEATURES: FeatureMap = {
  post: new Set(BUILTIN_FEATURES),
  comment: new Set(["image"]),
  guestbook: new Set(["image"]),
};

const KEY = /^(heading|list|quote|divider|code|embed|table|math|image|video|file|linkCard|bold|italic|underline|strike|inlineCode|link|cite|note|columns|caption|plugin:[a-z][a-z0-9-]{1,39})$/;

export function parseFeatures(raw: unknown): FeatureMap {
  const x = (raw ?? {}) as Record<string, unknown>;
  const one = (c: EditorContext) => {
    const v = x[c];
    return Array.isArray(v) ? new Set(v.filter((k): k is string => typeof k === "string" && KEY.test(k))) : DEFAULT_FEATURES[c];
  };
  return { post: one("post"), comment: one("comment"), guestbook: one("guestbook") };
}

/** For passing from the server to the client (sets don't cross). */
export const featureLists = (m: FeatureMap): Record<EditorContext, string[]> =>
  ({ post: [...m.post], comment: [...m.comment], guestbook: [...m.guestbook] });
export const featureSets = (l: Record<EditorContext, string[]>): FeatureMap =>
  ({ post: new Set(l.post), comment: new Set(l.comment), guestbook: new Set(l.guestbook) });

export const pluginFeature = (id: string) => `plugin:${id}`;
/** Any text formatting at all (the toolbar's format group). */
export const anyInline = (f: Features) => INLINE_FEATURES.some((k) => f.has(k));
