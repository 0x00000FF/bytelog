import { plural } from "@/i18n/format";
import type { Messages } from "../ko";

export const composer: Messages["composer"] = {
  visibility: "公開範囲",
  noCategory: "カテゴリーなし",
  title: "タイトル",
  titleOptional: "タイトル (任意)",
  body: "本文",
  comment: "コメント",
  attachFile: "ファイルを添付",
  removeAttachment: "添付ファイルを削除",
  newFile: "新しいファイル",
  droppedFiles: plural("既存の添付ファイル{n}件が外れます。"),
  passwordConfirm: "パスワード (確認)",
  passwordRequired: "パスワードを入力してください。",
  passwordTooShort: "パスワードは8文字以上にしてください。",
  passwordMismatch: "確認用のパスワードが一致しません。",
  uploading: "アップロード中: {name}",
  saving: "保存中…",
  publish: "公開する",
  postComment: "コメントする",
  openFailed: "開けませんでした。",
  schedule: {
    option: "予約",
    at: "公開日時",
    past: "予約日時は現在より後にしてください。",
  },
  republish: {
    message: "投稿日時を現在に変更しますか？",
    now: "現在に変更",
    keep: "そのままにする",
  },
  draft: {
    offer: "下書き · {date}",
    load: "読み込む",
    discard: "破棄",
    save: "下書き保存",
    savedAt: "下書き保存 {date}",
    saveFailed: "下書きを保存できませんでした。",
    loadFailed: "下書きを読み込めませんでした。",
  },
  tag: {
    add: "タグを追加",
    remove: "タグ「{tag}」を削除",
    invalid: "「{tag}」はタグとして使えません。",
  },
};
