"use client";

import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { Icon, faRightFromBracket } from "./icons";

export function LogoutButton() {
  const router = useRouter();
  return (
    <button
      type="button"
      className="nav-link link-button"
      onClick={async () => {
        await api("/api/auth/logout", { method: "POST" });
        router.push("/");
        router.refresh();
      }}
    >
      <Icon icon={faRightFromBracket} /> 로그아웃
    </button>
  );
}
