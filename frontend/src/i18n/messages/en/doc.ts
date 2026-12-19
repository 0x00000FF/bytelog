import { plural } from "@/i18n/format";
import type { Messages } from "../ko";

export const doc: Messages["doc"] = {
  figure: "Figure",
  table: "Table",
  code: "Listing",
  video: "Video",
  references: "References",
  backToCitation: "Back to the citation",
  copy: "Copy",
  copied: "Copied",
  copyCode: "Copy code",
  openVideo: "Watch the video",
  openImage: "View larger",
  close: "Close",
  previous: "Previous image",
  next: "Next image",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  zoomReset: "Actual size",
  imageCount: "{n} / {total}",
  hashMismatch: "The file's SHA-256 doesn't match, so it wasn't saved.",
  fileUnavailable: "Couldn't load the file.",
  taken: "Taken",
  videoMark: "Video",
  photos: plural("{n} photos", "{n} photo"),
};
