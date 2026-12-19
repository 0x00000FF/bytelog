import type { Messages } from "../ko";

export const protect: Messages["protect"] = {
  open: "開く",
  wrongPassword: "パスワードが正しくありません。",
  decryptFailed: "復号できませんでした。",
  fileDecryptFailed: "ファイルを復号できませんでした。",
  fileFetchFailed: "ファイルを取得できませんでした ({status})。",
  noReplyPassword: "暗号化されたコメントを開くパスワードがありません。",
  attachmentFetchFailed: "添付ファイルを取得できませんでした: {name}",
};
