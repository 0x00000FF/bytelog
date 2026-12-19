"use client";

import { useRouter } from "next/navigation";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { Icon, faRightFromBracket } from "./icons";

export function LogoutButton() {
  const router = useRouter();
  const { m } = useI18n();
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
      <Icon icon={faRightFromBracket} /> {m.nav.logout}
    </button>
  );
}
