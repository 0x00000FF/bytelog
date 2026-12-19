"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Icon, faMagnifyingGlass } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { TABS } from "./AdminNav";
import { SETTINGS, normalize, score } from "./searchIndex";
import "@/styles/admin-search.css";

interface Result {
  key: string;
  href: string;
  label: string;
  /** Page › section, shown under the label. */
  where: string;
  /** Text to look for on the page; null for a whole page. */
  find: string | null;
  icon: (typeof TABS)[number]["icon"];
}

/** Where the admin page ends: /admin, /admin/site … (pathname is /{lang}/admin/… under the rewrite). */
const pageOf = (pathname: string) => pathname.replace(/^\/[a-z]{2}(?=\/admin)/, "");

/** Scrolls to the element showing `text` in the admin page and flashes it; waits for it to load. */
function reveal(text: string) {
  const target = normalize(text);
  const find = () => {
    const root = document.querySelector("main.admin");
    if (!root) return null;
    const candidates = root.querySelectorAll<HTMLElement>("h1, h2, h3, legend, label, .setting-field > span:first-child, .setting-rows li");
    for (const el of candidates) {
      const own = normalize(el.innerText ?? "");
      if (own === target || (el.matches("label") && own.startsWith(target))) return el;
    }
    return null;
  };
  const show = (el: HTMLElement) => {
    const box = el.closest<HTMLElement>(".setting-rows > li, .setting-field, section") ?? el;
    box.scrollIntoView({ block: "center", behavior: "smooth" });
    box.classList.remove("search-hit");
    void box.offsetWidth; // restart the animation
    box.classList.add("search-hit");
    setTimeout(() => box.classList.remove("search-hit"), 2200);
  };
  const now = find();
  if (now) { show(now); return; }
  // The page may still be loading its data: watch for the setting to appear, for a few seconds.
  const observer = new MutationObserver(() => {
    const el = find();
    if (el) { observer.disconnect(); clearTimeout(stop); show(el); }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const stop = setTimeout(() => observer.disconnect(), 6000);
}

export function AdminSearch() {
  const { m } = useI18n();
  const router = useRouter();
  const pathname = usePathname();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // Set when a result on another page is picked; revealed once that page is shown.
  const pending = useRef<{ page: string; find: string } | null>(null);

  const results = useMemo<Result[]>(() => {
    if (!query.trim()) return [];
    const tab = (segment: string) => TABS.find((t) => t.segment === segment);
    const found: (Result & { score: number })[] = [];
    for (const t of TABS) {
      const label = m.admin.tabs[t.tab];
      const s = score(query, label, [m.admin.groups[t.group]], []);
      if (s > 0) found.push({ key: `tab:${t.segment}`, href: t.href, label, where: m.admin.groups[t.group], find: null, icon: t.icon, score: s + 0.5 });
    }
    for (const [i, e] of SETTINGS.entries()) {
      const t = tab(e.segment);
      if (!t) continue;
      const label = e.label(m);
      const section = e.section?.(m);
      const page = m.admin.tabs[t.tab];
      const s = score(query, label, [page, section ?? ""], e.keywords ?? []);
      if (s > 0) {
        found.push({
          key: `set:${i}`, href: e.href ?? t.href, label, find: label, icon: t.icon, score: s,
          where: section && section !== label && section !== page ? `${page} › ${section}` : page,
        });
      }
    }
    return found.sort((a, b) => b.score - a.score).slice(0, 8);
  }, [query, m]);

  useEffect(() => {
    const p = pending.current;
    if (p && pageOf(pathname) === p.page) {
      pending.current = null;
      reveal(p.find);
    }
  }, [pathname]);

  // "/" anywhere outside a field jumps to the search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      e.preventDefault();
      input.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  function go(r: Result) {
    setOpen(false);
    setQuery("");
    input.current?.blur();
    if (pageOf(pathname) === r.href) {
      if (r.find) reveal(r.find);
      else window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    pending.current = r.find ? { page: r.href, find: r.find } : null;
    router.push(r.href);
  }

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(results.length - 1, a + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); if (results[active]) go(results[active]); }
    else if (e.key === "Escape") { if (query) setQuery(""); else input.current?.blur(); setOpen(false); }
  }

  const showList = open && query.trim().length > 0;
  return (
    <div className="admin-search" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); }}>
      <div className="admin-search-box">
        <Icon icon={faMagnifyingGlass} className="admin-search-icon" />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label={m.admin.search.label}
          aria-expanded={showList}
          aria-controls={`${id}-results`}
          aria-activedescendant={showList && results[active] ? `${id}-${active}` : undefined}
          placeholder={m.admin.search.placeholder}
          value={query}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => { setQuery(e.target.value); setActive(0); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKey}
        />
        {!query && <kbd className="admin-search-key" aria-hidden="true">/</kbd>}
      </div>
      {showList && (
        <ul className="admin-search-results" id={`${id}-results`} role="listbox" aria-label={m.admin.search.label}>
          {results.length === 0 ? (
            <li className="admin-search-empty" role="presentation">{m.admin.search.empty}</li>
          ) : results.map((r, i) => (
            <li
              key={r.key}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? "active" : undefined}
              onPointerEnter={() => setActive(i)}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => go(r)}
            >
              <Icon icon={r.icon} className="admin-search-result-icon" />
              <span className="admin-search-text">
                <span className="admin-search-label">{r.label}</span>
                <span className="admin-search-where">{r.where}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
