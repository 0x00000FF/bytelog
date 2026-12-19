"use client";

import Link from "next/link";
import { createContext, use, useCallback, useEffect, useState, type ReactNode } from "react";
import { Avatar } from "@/components/Avatar";
import { useConfirm } from "@/components/ConfirmDialog";
import { Loading } from "@/components/Loading";
import { Icon, faArrowUpRightFromSquare, faCircleExclamation, faShieldHalved } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { ApiError, api } from "@/lib/api-client";
import { KindBadge, UserBadges, detailOf, type UserAdminDetail, type UserAdminDetailResponse } from "../parts";

interface UserData {
  username: string;
  /** `/api/admin/users/{username}`. */
  base: string;
  user: UserAdminDetail | null;
  missing: boolean;
  failed: boolean;
  reload: () => Promise<void>;
}

const Ctx = createContext<UserData | null>(null);

export function useUser(): UserData {
  const data = use(Ctx);
  if (!data) throw new Error("useUser outside <UserProvider>");
  return data;
}

/** Loads one user (GET /api/admin/users/{username}) for the head, the tab bar's page and its actions. */
export function UserProvider({ username, children }: { username: string; children: ReactNode }) {
  const base = `/api/admin/users/${encodeURIComponent(username)}`;
  const [user, setUser] = useState<UserAdminDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(() => api<UserAdminDetailResponse>(base).then((d) => setUser(detailOf(d)), (e) => {
    if (e instanceof ApiError && e.status === 404) setMissing(true);
    else setFailed(true);
  }), [base]);

  useEffect(() => {
    reload();
  }, [reload]);

  return (
    <Ctx value={{ username, base, user, missing, failed, reload }}>
      <div className="user-detail">{children}</div>
    </Ctx>
  );
}

/** Avatar, name and badges: the same on every page of the user. */
export function UserHead() {
  const { m } = useI18n();
  const { user: u, missing, failed } = useUser();
  if (missing) return <p className="empty">{m.users.notFound}</p>;
  if (failed) return <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>;
  if (!u) return <Loading />;
  return (
    <header className="user-head compact">
      <Avatar name={u.name} url={u.avatarUrl ?? null} size={48} />
      <div>
        <h1 className="admin-title user-title">
          {u.name} <UserBadges user={u} />
          {u.kind !== "guest" && (
            <Link href={`/u/${encodeURIComponent(u.username)}`} className="profile-link" aria-label={u.name}>
              <Icon icon={faArrowUpRightFromSquare} />
            </Link>
          )}
        </h1>
        <p className="muted user-meta">
          <span>@{u.username}</span>
          {u.email && <span>{u.email}</span>}
          <KindBadge user={u} />
          {u.twoFactor && <span className="badge"><Icon icon={faShieldHalved} /> {m.users.twoFactor}</span>}
        </p>
      </div>
    </header>
  );
}

export type Ask = { message: string; confirmLabel: string; danger?: boolean };

/** One admin action at a time: asks first when `ask` is given, runs the call, reloads the user. */
export function useUserAction<A extends string>() {
  const { m, errorText } = useI18n();
  const confirm = useConfirm();
  const { reload } = useUser();
  const [busy, setBusy] = useState<A | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function run(action: A, call: () => Promise<unknown>, ask?: Ask, doneText?: string) {
    if (ask && !(await confirm(ask))) return false;
    setBusy(action);
    setError(null);
    setDone(null);
    try {
      await call();
      await reload();
      if (doneText) setDone(doneText);
      return true;
    } catch (e) {
      setError(errorText(e, m.common.requestFailed).join(" "));
      return false;
    } finally {
      setBusy(null);
    }
  }

  return { busy, error, done, setDone, run };
}
