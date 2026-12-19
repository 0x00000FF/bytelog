import type { Messages } from "../ko";

export const auth: Messages["auth"] = {
  username: "ユーザー名",
  login: "ログイン",
  register: "登録",
  retryIn: "{min}分{sec}秒後に再試行できます。",
  twoFactor: {
    code: "認証コードまたはリカバリーコード",
    verify: "確認",
    back: "最初から",
  },
  guest: {
    name: "名前",
    email: "メールアドレス",
    body: "コメント",
    submit: "コメントする",
    failed: "投稿できませんでした。",
  },
};
