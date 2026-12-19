import Link from "next/link";
import { getI18n } from "@/i18n/server";
import { getAuthState } from "@/lib/session";
import { getCommentOptions } from "@/lib/guestbook";
import { ProfileMenu } from "./ProfileMenu";
import "@/styles/profile-menu.css";
import { Icon, faBookOpen, faRightToBracket, faUserPlus } from "./icons";

export async function HeaderNav() {
  const [{ user, registrationOpen }, { m }, options] = await Promise.all([getAuthState(), getI18n(), getCommentOptions()]);
  return (
    <nav className="nav">
      {options.guestbook && (
        <Link href="/guestbook" className="nav-link">
          <Icon icon={faBookOpen} /> <span className="nav-label">{m.nav.guestbook}</span>
        </Link>
      )}
      {user ? (
        <ProfileMenu name={user.name ?? user.username} username={user.username} avatarUrl={user.avatarUrl ?? null} isAdmin={user.isAdmin} />
      ) : (
        <>
          {registrationOpen && (
            <Link href="/register" className="nav-link">
              <Icon icon={faUserPlus} /> <span className="nav-label">{m.nav.register}</span>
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
