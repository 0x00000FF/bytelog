"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { Avatar } from "./Avatar";
import {
  Icon, faChevronDown, faFileLines, faGauge, faPenToSquare, faRightFromBracket, faShieldHalved,
} from "./icons";

interface Props {
  name: string;
  username: string;
  avatarUrl: string | null;
  isAdmin: boolean;
}

/** The signed-in visitor's menu in the header: own pages, writing and admin (admins), logging out. */
export function ProfileMenu({ name, username, avatarUrl, isAdmin }: Props) {
  const { m } = useI18n();
  const router = useRouter();
  const pathname = usePathname();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // Open on the page it was opened on: any navigation closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const setOpen = (next: boolean | ((was: boolean) => boolean)) =>
    setOpenOn((cur) => ((typeof next === "function" ? next(cur === pathname) : next) ? pathname : null));

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpenOn(null); };
    document.addEventListener("pointerdown", away);
    menu.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
  const close = (focusTrigger = true) => { setOpen(false); if (focusTrigger) trigger.current?.focus(); };

  function onMenuKey(e: React.KeyboardEvent) {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const move = (i: number) => { e.preventDefault(); list[(i + list.length) % list.length]?.focus(); };
    if (e.key === "ArrowDown") move(at + 1);
    else if (e.key === "ArrowUp") move(at - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(list.length - 1);
    else if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "Tab") close(false);
  }

  async function logout() {
    close(false);
    await api("/api/auth/logout", { method: "POST" });
    router.push("/");
    router.refresh();
  }

  return (
    <div ref={root} className={`profile-menu${open ? " open" : ""}`}>
      <button
        ref={trigger}
        type="button"
        className="nav-link nav-me"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={`${id}-menu`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "ArrowDown" && !open) { e.preventDefault(); setOpen(true); } }}
      >
        <Avatar name={name} url={avatarUrl} size={24} />
        <span className="nav-me-name">{name}</span>
        <Icon icon={faChevronDown} className="profile-menu-chevron" />
      </button>
      {open && (
        <div ref={menu} id={`${id}-menu`} role="menu" aria-label={name} className="profile-menu-list" onKeyDown={onMenuKey}>
          <div className="profile-menu-who" role="presentation">
            <strong>{name}</strong>
            <span>@{username}</span>
          </div>
          <Link role="menuitem" href="/me" onClick={() => close(false)}><Icon icon={faFileLines} /> {m.nav.myPosts}</Link>
          <Link role="menuitem" href="/me/security" onClick={() => close(false)}><Icon icon={faShieldHalved} /> {m.nav.account}</Link>
          {isAdmin && (
            <>
              <div className="profile-menu-sep" role="separator" />
              <Link role="menuitem" href="/write" onClick={() => close(false)}><Icon icon={faPenToSquare} /> {m.nav.write}</Link>
              <Link role="menuitem" href="/admin" onClick={() => close(false)}><Icon icon={faGauge} /> {m.nav.admin}</Link>
            </>
          )}
          <div className="profile-menu-sep" role="separator" />
          <button role="menuitem" type="button" className="profile-menu-logout" onClick={logout}>
            <Icon icon={faRightFromBracket} /> {m.nav.logout}
          </button>
        </div>
      )}
    </div>
  );
}
