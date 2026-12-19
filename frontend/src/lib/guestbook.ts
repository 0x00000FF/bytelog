import "server-only";
import { cache } from "react";
import { apiGet } from "./api-server";
import type { CommentOptions } from "./types";

const CLOSED: CommentOptions = { members: false, guests: false, providers: [], guestbook: false };

/** Who may comment, and whether the guestbook is open: one call per request, however many parts ask. */
export const getCommentOptions = cache(async (): Promise<CommentOptions> =>
  (await apiGet<CommentOptions>("/api/auth/comment-options").catch(() => null)) ?? CLOSED);
