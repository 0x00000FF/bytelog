"use client";

import Form from "next/form";
import { usePathname, useSearchParams } from "next/navigation";
import { Icon, faMagnifyingGlass } from "./icons";

/** Header search. On /search it shows the current query. */
export function SearchBox() {
  const pathname = usePathname();
  const params = useSearchParams();
  const q = pathname === "/search" ? params.get("q") ?? "" : "";
  return (
    <Form action="/search" className="search-box" role="search">
      <input key={q} type="search" name="q" placeholder="검색" aria-label="검색어" defaultValue={q} maxLength={200} />
      <button type="submit" aria-label="검색"><Icon icon={faMagnifyingGlass} /></button>
    </Form>
  );
}

/** Rendered while the header's client part loads (it reads the URL). */
export function SearchBoxFallback() {
  return (
    <form action="/search" className="search-box" role="search">
      <input type="search" name="q" placeholder="검색" aria-label="검색어" maxLength={200} />
      <button type="submit" aria-label="검색"><Icon icon={faMagnifyingGlass} /></button>
    </form>
  );
}
