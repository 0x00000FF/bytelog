import Link from "next/link";
import { getAuthState } from "@/lib/session";
import { LogoutButton } from "./LogoutButton";
import { Avatar } from "./Avatar";
import { Icon, faFolderOpen, faPenToSquare, faRightToBracket, faUserPlus } from "./icons";

export async function HeaderNav() {
  const { user, setupRequired, registrationOpen } = await getAuthState();
  return (
    <nav className="nav">
      {user ? (
        <>
          {user.isAdmin && (
            <>
              <Link href="/write" className="nav-link">
                <Icon icon={faPenToSquare} /> 글쓰기
              </Link>
              <Link href="/admin/categories" className="nav-link">
                <Icon icon={faFolderOpen} /> 카테고리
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
              <Icon icon={faUserPlus} /> {setupRequired ? "블로그 시작하기" : "가입"}
            </Link>
          )}
          <Link href="/login" className="nav-link">
            <Icon icon={faRightToBracket} /> 로그인
          </Link>
        </>
      )}
    </nav>
  );
}
