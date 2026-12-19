import type { Messages } from "../ko";

export const csp: Messages["csp"] = {
  mode: "適用方法",
  modes: { enforce: "ブロック", report: "報告のみ" },
  sources: "許可するオリジン",
  directives: {
    "script-src": "スクリプト",
    "style-src": "スタイル",
    "img-src": "画像",
    "font-src": "フォント",
    "connect-src": "通信",
    "media-src": "音声・動画",
    "frame-src": "埋め込み",
  },
  builtIn: "組み込み",
  newSource: "追加するオリジン",
  removeOf: "{name}を削除",
  header: "ヘッダー",
  reports: "違反レポート",
  noReports: "報告された違反はありません。",
  refresh: "再読み込み",
  clearAll: "すべて削除",
  confirmClear: "違反レポートをすべて削除しますか？",
  allow: "許可",
  allowOf: "{name}を許可",
  columns: { directive: "ディレクティブ", blocked: "ブロックされたオリジン", page: "ページ", count: "回数", lastSeen: "最終" },
  kinds: { inline: "インライン", eval: "eval", "wasm-eval": "wasm-eval" },
};
