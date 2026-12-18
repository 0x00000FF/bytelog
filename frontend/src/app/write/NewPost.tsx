"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Composer } from "@/components/Composer";

export function NewPost({ draftId }: { draftId?: string }) {
  const router = useRouter();
  // Next.js keeps visited pages alive (hidden) for back navigation; start the next post empty
  // instead of showing the last one's text again.
  const [key, setKey] = useState(0);
  return (
    <Composer
      key={`${key}:${draftId ?? ""}`}
      mode="create"
      isRoot
      draftId={key === 0 ? draftId : undefined}
      onDone={(id) => {
        setKey((k) => k + 1);
        router.push(`/e/${id}`);
        router.refresh();
      }}
    />
  );
}
