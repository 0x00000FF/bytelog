"use client";

import { fileUrl, openFile } from "@/lib/doc/files";
import type { ArchiveListing, FileRef } from "@/lib/doc/schema";
import { FileCard } from "./FileCard";

/**
 * A file block on the page: the shared FileCard. Plain files download straight from the API;
 * protected ones are fetched, decrypted and checked against their SHA-256 before anything is saved.
 */
export function DocFile({ file, archive }: { file: FileRef; archive?: ArchiveListing }) {
  const encrypted = Boolean(file.key && file.iv);
  return <FileCard file={file} archive={archive} open={openFile} href={encrypted ? undefined : fileUrl(file)} />;
}
