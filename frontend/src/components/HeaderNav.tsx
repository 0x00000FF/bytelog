import Link from "next/link";
import { getI18n } from "@/i18n/server";
import { getAuthState } from "@/lib/session";
import { ProfileMenu } from "./ProfileMenu";
import "@/styles/profile-menu.css";
import { Icon, faRightToBracket, faUserPlus } from "./icons";

export async function HeaderNav() {
  const [{ user, setupRequired, registrationOpen }, { m }] = await Promise.all([getAuthState(), getI18n()]);
  return (
    <nav className="nav">
      {user ? (
        <ProfileMenu name={user.name ?? user.username} username={user.username} avatarUrl={user.avatarUrl ?? null} isAdmin={user.isAdmin} />
      ) : (
        <>
          {(setupRequired || registrationOpen) && (
            <Link href="/register" className="nav-link">
              <Icon icon={faUserPlus} /> <span className="nav-label">{setupRequired ? m.nav.start : m.nav.register}</span>
            </Link>
          )}
          <Link href="/login" className="nav-link">
            <Icon icon={faRightToBracket} /> <span className="nav-label">{m.nav.login}</span>
          </Link>
        </>
      )}
    </nav>
  );
}
