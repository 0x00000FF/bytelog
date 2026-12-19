"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useI18n } from "@/i18n/client";
import { Icon, faArrowUp, faFolder } from "./icons";
import { TocButton } from "./doc/Toc";
import "@/styles/sticky-post-bar.css";

interface Info { title: string; category: { name: string; href: string } | null }

/**
 * Once the post's title has scrolled out of view, a bar sticks to the top of the window with the
 * category, the title, the table of contents (narrow screens; wide ones have it in the sidebar)
 * and a way back to the top. It reads them from the rendered post, so it works the same for
 * protected posts once they are unlocked.
 */
export function StickyPostBar() {
  const { m } = useI18n();
  const [info, setInfo] = useState<Info | null>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    let io: IntersectionObserver | null = null;
    const attach = (h1: HTMLElement) => {
      const article = h1.closest("article") ?? document;
      const links = article.querySelectorAll<HTMLAnchorElement>(".category-path .category-link:not(.ancestor-category), .category-link");
      const own = links[links.length - 1] ?? null;
      setInfo({ title: h1.textContent?.trim() ?? "", category: own ? { name: own.textContent?.trim() ?? "", href: own.getAttribute("href") ?? "" } : null });
      io = new IntersectionObserver(([e]) => setShown(!e.isIntersecting && e.boundingClientRect.top < 0));
      io.observe(h1);
    };
    const find = () => document.querySelector<HTMLElement>("main h1.entry-title");
    const first = find();
    if (first) { attach(first); return () => io?.disconnect(); }
    // A protected post shows its title only after it is unlocked.
    const mo = new MutationObserver(() => { const h1 = find(); if (h1) { mo.disconnect(); attach(h1); } });
    mo.observe(document.body, { childList: true, subtree: true });
    return () => { mo.disconnect(); io?.disconnect(); };
  }, []);

  if (!info) return null;
  const toTop = () => window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });

  return (
    <div className={`sticky-post-bar${shown ? " shown" : ""}`} aria-hidden={!shown} inert={!shown}>
      <div className="container sticky-post-bar-inner">
        {info.category && (
          <Link href={info.category.href} className="sticky-post-category"><Icon icon={faFolder} /> {info.category.name}</Link>
        )}
        <button type="button" className="sticky-post-title" onClick={toTop}>{info.title}</button>
        <TocButton hidden={!shown} />
        <button type="button" className="sticky-post-top" onClick={toTop}>
          <Icon icon={faArrowUp} /> <span>{m.entry.backToTop}</span>
        </button>
      </div>
    </div>
  );
}
