"use client";

import { useEffect, useState } from "react";
import { decryptedUrl, fileUrl } from "@/lib/doc/files";
import type { FileRef } from "@/lib/doc/schema";

/**
 * A file's URL for <img>/<video>: the API's for plain files, a decrypted object URL for protected
 * ones (null while decrypting). No file: no URL.
 */
export function useFileUrl(file: FileRef | null | undefined): { url: string | null; failed: boolean } {
  const encrypted = Boolean(file?.key && file?.iv);
  const [state, setState] = useState<{ id: string; url: string | null; failed: boolean }>({ id: "", url: null, failed: false });
  useEffect(() => {
    if (!file || !encrypted) return;
    let live = true;
    decryptedUrl(file).then(
      (url) => { if (live) setState({ id: file.id, url, failed: false }); },
      () => { if (live) setState({ id: file.id, url: null, failed: true }); });
    return () => { live = false; };
  }, [encrypted, file]);
  if (!file) return { url: null, failed: false };
  if (!encrypted) return { url: fileUrl(file), failed: false };
  return state.id === file.id ? { url: state.url, failed: state.failed } : { url: null, failed: false };
}
