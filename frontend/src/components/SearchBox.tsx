"use client";

import Form from "next/form";
import { usePathname, useSearchParams } from "next/navigation";
import { useI18n } from "@/i18n/client";
import { Icon, faMagnifyingGlass } from "./icons";

/** Header search. On /search it shows the current query. */
export function SearchBox() {
  const { m } = useI18n();
  const pathname = usePathname();
  const params = useSearchParams();
  const q = pathname === "/search" ? params.get("q") ?? "" : "";
  return (
    <Form action="/search" className="search-box" role="search">
      <input key={q} type="search" name="q" placeholder={m.common.search} aria-label={m.common.searchQuery} defaultValue={q} maxLength={200} />
      <button type="submit" aria-label={m.common.search}><Icon icon={faMagnifyingGlass} /></button>
    </Form>
  );
}

/** Rendered while the header's client part loads (it reads the URL). */
export function SearchBoxFallback() {
  const { m } = useI18n();
  return (
    <form method="post" noValidate action="/search" className="search-box" role="search">
      <input type="search" name="q" placeholder={m.common.search} aria-label={m.common.searchQuery} maxLength={200} />
      <button type="submit" aria-label={m.common.search}><Icon icon={faMagnifyingGlass} /></button>
    </form>
  );
}
