import type { Messages } from "../ko";
import { plural } from "@/i18n/format";

export const fileCard: Messages["fileCard"] = {
  download: "ダウンロード",
  copySha: "SHA-256 をコピー",
  copied: "コピーしました",
  hashing: "計算中",
  preview: "プレビュー",
  contents: "ファイル一覧",
  play: "再生",
  hide: "閉じる",
  folder: "フォルダ",
  entries: plural("{n} 項目"),
  truncated: plural("最初の {n} 件のみ表示"),
  pages: plural("{n} ページ"),
  morePages: "次のページ",
  textTruncated: "最初の {size} のみ表示",
  loading: "読み込み中",
  loadFailed: "プレビューを読み込めませんでした。",
};
