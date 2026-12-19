import type { Messages } from "../ko";

export const editorEmbed: Messages["editor"]["embed"] = {
  title: "Embed code",
  url: "GitHub, GitLab or Gitea file address",
  fetch: "Fetch",
  upload: "From a file",
  changeRange: "Change range",
  refetch: "Fetch again",
  detach: "Edit directly",
  detachConfirm: "The link to the source will be removed and can't be fetched again.",
  unpinned: "Not pinned",
  whole: "Whole file",
  start: "First line",
  end: "Last line",
  insert: "Insert",
  apply: "Apply",
  lines: "L{start}–L{end}",
  errors: {
    "code.url": "This isn't a file address that can be fetched.",
    "code.not_found": "The file was not found.",
    "code.too_large": "The file is too large.",
    "code.binary": "This isn't a text file.",
    "code.unsupported": "This repository host isn't supported.",
    "code.rate_limited": "Too many requests. Try again shortly.",
    "code.fetch": "The file could not be fetched.",
  },
};
