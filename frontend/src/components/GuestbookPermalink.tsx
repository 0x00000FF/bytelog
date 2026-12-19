"use client";

import Link from "next/link";
import { useI18n } from "@/i18n/client";
import type { CommentOptions, Me, Thread } from "@/lib/types";
import { GuestbookThread } from "./Guestbook";
import { Icon, faBookOpen } from "./icons";
import "@/styles/guestbook.css";

/** A guestbook entry's own page: the entry and its replies as the guestbook shows them. */
export function GuestbookPermalink({ thread, me, options }: { thread: Thread; me: Me | null; options: CommentOptions }) {
  const { m } = useI18n();
  return (
    <>
      <p className="guestbook-back"><Link href="/guestbook"><Icon icon={faBookOpen} /> {m.pages.guestbook.back}</Link></p>
      <GuestbookThread item={{ entry: thread.entry, replies: thread.replies, locked: false }} me={me} options={options} standalone />
    </>
  );
}
