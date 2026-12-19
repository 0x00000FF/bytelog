import type { Messages } from "../ko";
import { plural } from "@/i18n/format";

export const fileCard: Messages["fileCard"] = {
  download: "Download",
  copySha: "Copy SHA-256",
  copied: "Copied",
  hashing: "Computing",
  preview: "Preview",
  contents: "Contents",
  play: "Play",
  hide: "Hide",
  folder: "Folder",
  entries: plural("{n} entries", "{n} entry"),
  truncated: plural("Showing the first {n}", "Showing the first {n}"),
  pages: plural("{n} pages", "{n} page"),
  morePages: "More pages",
  textTruncated: "Showing the first {size}",
  loading: "Loading",
  loadFailed: "Couldn't load the preview.",
};
