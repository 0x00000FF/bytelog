import type { Messages } from "../ko";

export const profile: Messages["profile"] = {
  me: {
    title: "自分の記事",
    editProfile: "プロフィールを編集",
  },
  drafts: {
    title: "下書き",
    kinds: {
      new: "新しい記事",
      edit: "編集",
      reply: "コメント",
      guestbook: "ゲストブック",
    },
    untitled: "無題",
    delete: "下書きを削除",
  },
  user: {
    fallbackTitle: "ユーザー",
  },
  form: {
    title: "プロフィール",
    pickPhoto: "写真を選択",
    removePhoto: "写真を削除",
    name: "名前",
    bio: "自己紹介",
    view: "プロフィールを見る",
  },
};
