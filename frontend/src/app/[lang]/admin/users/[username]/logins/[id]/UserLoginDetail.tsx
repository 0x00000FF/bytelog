"use client";

import { LoginBack, LoginDetail } from "@/components/logins/LoginDetail";
import { useUser } from "../../UserData";

/** One of the user's sign-ins, under the user's head and tab bar. */
export function UserLoginDetail({ username, id }: { username: string; id: string }) {
  const { missing, failed } = useUser();
  if (missing || failed) return null;
  const base = `/admin/users/${encodeURIComponent(username)}`;
  return (
    <div className="security-page login-detail">
      <LoginBack href={`${base}/logins`} />
      <LoginDetail url={`/api${base}/logins/${encodeURIComponent(id)}`} admin />
    </div>
  );
}
