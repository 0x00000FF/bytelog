import type { Messages } from "../ko";

export const editorEmbed: Messages["editor"]["embed"] = {
  title: "コードの埋め込み",
  url: "GitHub・GitLab・Gitea のファイル URL",
  fetch: "取得",
  upload: "ファイルから",
  changeRange: "範囲を変更",
  refetch: "再取得",
  detach: "直接編集に切り替え",
  detachConfirm: "元ファイルとのつながりがなくなり、再取得できなくなります。",
  unpinned: "固定なし",
  whole: "全体",
  start: "開始行",
  end: "終了行",
  insert: "挿入",
  apply: "適用",
  lines: "L{start}–L{end}",
  errors: {
    "code.url": "取得できるファイルの URL ではありません。",
    "code.not_found": "ファイルが見つかりませんでした。",
    "code.too_large": "ファイルが大きすぎます。",
    "code.binary": "テキストファイルではありません。",
    "code.unsupported": "対応していないリポジトリです。",
    "code.rate_limited": "リクエストが多すぎます。しばらくしてからお試しください。",
    "code.fetch": "ファイルを取得できませんでした。",
  },
};
