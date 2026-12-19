import { plural } from "@/i18n/format";
import type { Messages } from "../ko";

export const pages: Messages["pages"] = {
  browse: "ナビゲーション",
  notFound: {
    title: "ページが見つかりません",
    home: "トップへ戻る",
  },
  search: {
    results: plural("{n}件"),
  },
  write: {
    heading: "新しい記事",
  },
  register: {
    closed: "現在、登録を受け付けていません。",
  },
  login: {
    externalFailed: "ログインできませんでした。",
  },
  category: {
    fallbackTitle: "カテゴリー",
    breadcrumb: "上位カテゴリー",
    subcategories: "サブカテゴリー",
  },
  entry: {
    notFound: "見つかりません",
    replyTitle: "コメント",
    protectedDescription: "パスワードで保護された記事",
  },
  edit: {
    post: "記事を編集",
    reply: "コメントを編集",
    guestbook: "ゲストブックの書き込みを編集",
  },
  guestbook: {
    title: "ゲストブック",
    submit: "書き込む",
    secret: "非公開の書き込みです。",
    empty: "まだ書き込みがありません。",
    confirmDelete: "この書き込みを削除しますか？",
    back: "ゲストブック",
  },
  history: {
    title: "履歴",
    current: "現在",
    restore: "このバージョンに戻す",
    restoreConfirm: "リビジョン {n} に戻しますか？",
    restoreFailed: "元に戻せませんでした。",
    fields: {
      title: "タイトル",
      visibility: "公開範囲",
      category: "カテゴリー",
      tags: "タグ",
      files: "添付ファイル",
    },
  },
};
