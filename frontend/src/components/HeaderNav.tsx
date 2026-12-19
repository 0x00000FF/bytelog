import Link from "next/link";
import { getI18n } from "@/i18n/server";
import { getAuthState } from "@/lib/session";
import { LanguageMenu } from "./LanguageMenu";
import { LogoutButton } from "./LogoutButton";
import { Avatar } from "./Avatar";
import { Icon, faGauge, faPenToSquare, faRightToBracket, faUserPlus } from "./icons";

export async function HeaderNav() {
  const [{ user, setupRequired, registrationOpen }, { m }] = await Promise.all([getAuthState(), getI18n()]);
  return (
    <nav className="nav">
      {user ? (
        <>
          {user.isAdmin && (
            <>
              <Link href="/write" className="nav-link">
                <Icon icon={faPenToSquare} /> {m.nav.write}
              </Link>
              <Link href="/admin" className="nav-link">
                <Icon icon={faGauge} /> {m.nav.admin}
              </Link>
            </>
          )}
          <Link href="/me" className="nav-link nav-me">
            <Avatar name={user.name ?? user.username} url={user.avatarUrl ?? null} size={24} /> {user.name ?? user.username}
          </Link>
          <LogoutButton />
        </>
      ) : (
        <>
          {(setupRequired || registrationOpen) && (
            <Link href="/register" className="nav-link">
              <Icon icon={faUserPlus} /> {setupRequired ? m.nav.start : m.nav.register}
            </Link>
          )}
          <Link href="/login" className="nav-link">
            <Icon icon={faRightToBracket} /> {m.nav.login}
          </Link>
        </>
      )}
      <LanguageMenu />
    </nav>
  );
}
