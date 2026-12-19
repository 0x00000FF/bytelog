import type { Messages } from "../ko";

export const protect: Messages["protect"] = {
  open: "Open",
  wrongPassword: "Wrong password.",
  decryptFailed: "Couldn't decrypt.",
  fileDecryptFailed: "Couldn't decrypt the file.",
  fileFetchFailed: "Couldn't download the file ({status}).",
  noReplyPassword: "There is no password to open the encrypted comments.",
  attachmentFetchFailed: "Couldn't download the attachment: {name}",
};
