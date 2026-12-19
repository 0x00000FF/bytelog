"use client";

import Link from "next/link";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface TabItem {
  key: string;
  href: string;
  label: React.ReactNode;
  /** Section heading shown before the first tab of each group (sidebars). */
  group?: string;
}

/**
 * Navigation tabs that switch the moment they are clicked. `current` is the tab the server rendered
 * (known in the first HTML); a click marks the new tab right away and the next page's `current`
 * takes over when it arrives.
 */
export function TabLinks({ items, current, className, label }: {
  items: TabItem[];
  current: string | null;
  className: string;
  label: string;
}) {
  const [clicked, setClicked] = useState<{ key: string; from: string | null } | null>(null);
  // Next keeps a page it navigated away from mounted but hidden, and shows that same copy again on
  // the way back. Hiding runs layout-effect cleanups: forget the click then, or it would still win.
  useLayoutEffect(() => () => setClicked(null), []);
  const active = clicked && clicked.from === current ? clicked.key : current;
  const nav = useRef<HTMLElement>(null);
  // In a row that scrolls sideways (narrow screens), bring the current tab into view.
  useEffect(() => {
    const el = nav.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    const a = el.querySelector<HTMLElement>('[aria-current="page"]');
    if (a) el.scrollTo({ left: a.offsetLeft - (el.clientWidth - a.offsetWidth) / 2, behavior: "instant" });
  }, [active]);
  return (
    <nav ref={nav} className={className} aria-label={label}>
      {items.map((t, i) => (
        <Fragment key={t.key}>
        {t.group && t.group !== items[i - 1]?.group && <span className="tab-group" role="presentation">{t.group}</span>}
        <Link
          href={t.href}
          className={t.key === active ? "active" : undefined}
          aria-current={t.key === active ? "page" : undefined}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            setClicked({ key: t.key, from: current });
          }}
        >
          {t.label}
        </Link>
        </Fragment>
      ))}
    </nav>
  );
}
