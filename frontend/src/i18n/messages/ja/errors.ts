import type { Messages } from "../ko";

export const errors: Messages["errors"] = {
  // posts and comments
  "entry.visibility_invalid": "公開範囲は公開、限定公開、保護、非公開のいずれかにしてください。",
  "entry.title_required": "タイトルを入力してください。",
  "entry.title_too_long": "タイトルは{0}文字以内にしてください。",
  "entry.body_too_long": "本文は{0}文字以内にしてください。",
  "entry.empty": "本文を書くか、添付ファイルか参考文献を追加してください。",
  "entry.owner_only": "ブログのオーナーだけが新しい記事を書けます。",
  "entry.edit_forbidden": "投稿者だけが編集できます。",
  "entry.delete_forbidden": "投稿者か管理者だけが削除できます。",
  "reply.visibility": "コメントは公開か非公開のみ選べます。",
  "reply.no_category": "コメントにはカテゴリーを設定できません。",
  "reply.parent_invalid": "コメント先の記事が正しくありません。",
  "reply.parent_missing": "コメント先の記事がありません。",
  "comment.not_allowed": "現在このアカウントではコメントできません。",
  "thread.protected": "保護された記事のコメントは記事のパスワードで暗号化する必要があります。",
  "thread.unprotected": "保護されていない記事のコメントは暗号化できません。",
  "thread.replies_must_follow": "記事の保護設定を変えるときは、すべてのコメントも一緒に保存し直す必要があります。",
  "thread.reply_mismatch": "保存し直すコメントがこの記事のコメントと一致しません。",
  "thread.reply_conflict": "その間にコメントが変更されました。もう一度お試しください。",
  "thread.reply_invalid": "保存し直すコメントが正しくありません。",
  "thread.too_many_replies": "一度に保存し直すコメントが多すぎます。",
  "protection.invalid": "暗号化データが正しくありません。",
  "revision.not_restorable": "このリビジョンには戻せません。",

  // guests
  "guest.disabled": "ゲストのコメントは受け付けていません。",
  "guest.name": "名前を{0}文字以内で入力してください。",
  "guest.email": "正しいメールアドレスを入力してください。",
  "guest.reply_only": "ゲストはコメントのみ書けます。",
  "guest.visibility": "ゲストのコメントは公開のみです。",

  // tags and categories
  "tag.invalid": "正しくないタグです。",
  "tag.format": "タグには文字、数字、「-」、「_」を{0}文字まで使えます。",
  "tag.too_many": "タグは{0}個までです。",
  "category.invalid": "正しくないカテゴリーです。",
  "category.not_found": "そのカテゴリーはありません。",
  "category.name": "カテゴリー名を{0}文字以内で入力してください。",
  "category.name_taken": "同じ名前のカテゴリーがあります。",
  "category.slug": "スラッグには文字、数字、「-」、「_」を{0}文字まで使えます。",
  "category.slug_underivable": "この名前からはスラッグを作れません。スラッグを入力してください。",
  "category.slug_taken": "同じスラッグのカテゴリーがあります。",
  "category.position": "順序は{0}から{1}の間にしてください。",

  // attachments
  "file.missing": "アップロードするファイルを選んでください。",
  "file.too_large": "ファイルは{0}MiBまでです。",
  "file.too_many": "添付ファイルは{0}個までです。",
  "file.invalid": "正しくない添付ファイルです。",
  "file.not_allowed": "自分でアップロードした添付ファイルのみ使えます。",

  // references
  "reference.too_many": "参考文献は{0}件までです。",
  "reference.entry_invalid": "正しくない記事のアドレスです。",
  "reference.label_too_long": "参考文献の表示名は{0}文字以内にしてください。",
  "reference.title_required": "参考文献のタイトルを入力してください。",
  "reference.url_required": "http(s)で始まるURLを入力してください。",
  "reference.url": "URLはhttp(s)で始まる必要があります。",
  "reference.authors_title_required": "著者とタイトルを入力してください。",
  "reference.date": "日付はYYYY、YYYY-MM、YYYY-MM-DDの形式で入力してください。",
  "reference.page_start_required": "終了ページを入れるには開始ページも入力してください。",
  "reference.doi": "正しくないDOIです。",
  "reference.doi_or_url": "DOIとURLはどちらか一方だけ入力してください。",
  "reference.too_long": "参考文献の項目が長すぎます。",
  "reference.kind": "正しくない参考文献の種類です。",
  "reference.not_allowed": "参照した記事がないか、閲覧できない記事です。",

  // lists and search
  "author.invalid": "正しくない投稿者です。",
  "search.query_too_long": "検索語が長すぎます。",
  "page.invalid": "ページは1から{0}、ページサイズは1から{1}の間にしてください。",

  // accounts
  "auth.username_format": "ユーザー名は文字、数字、「_」で{0}〜{1}文字にしてください。",
  "auth.password_length": "パスワードは{0}〜{1}文字にしてください。",
  "auth.username_taken": "そのユーザー名はすでに使われています。",
  "auth.registration_closed": "現在、登録を受け付けていません。",
  "auth.wrong_credentials": "ユーザー名かパスワードが正しくありません。",
  "auth.too_many_attempts": "ログインの失敗が多すぎます。",
  "auth.unavailable": "現在ログインできません。しばらくしてからもう一度お試しください。",

  // profile
  "profile.name_too_long": "名前は{0}文字以内にしてください。",
  "profile.bio_too_long": "自己紹介は{0}文字以内にしてください。",
  "profile.avatar_invalid": "プロフィール画像は自分でアップロードしたPNG、JPEG、GIF、WebP画像にしてください。",
  "profile.avatar_too_large": "プロフィール画像は{0}MiBまでです。",

  // drafts
  "draft.target_invalid": "正しくない下書きです。",
  "draft.invalid": "正しくない下書きです。",
  "draft.too_many": "下書きは{0}件までです。",
  "draft.too_large": "下書きが大きすぎます。",

  // admin
  "admin.bulk_ids": "記事を1件から{0}件まで選んでください。",
  "sns.unknown_provider": "不明なSNSです。",
  "sns.client_id": "Client IDを確認してください。",
  "sns.client_secret": "Client Secretを確認してください。",
  "sns.client_secret_required": "Client Secretを入力してください。",

  // requests
  "request.header_missing": "リクエストが正しくありません。",
  "site.name": "サイト名を1～{0}文字で入力してください。",
  "site.description": "サイトの説明は{0}文字以内にしてください。",
  "site.url": "サイトのアドレスは http(s) で始まる URL にしてください。",
  "site.post_policy": "投稿権限が正しくありません。",
  "site.retention": "保存期間は{0}～{1}日にしてください。",
  "account.no_password": "このアカウントはパスワードを使いません。",
  "auth.wrong_password": "パスワードが正しくありません。",
  "auth.password_same": "現在とは別のパスワードを入力してください。",
  "auth.2fa_invalid": "認証コードが正しくありません。",
  "auth.2fa_no_setup": "2段階認証の設定をやり直してください。",
  "auth.2fa_expired": "時間切れです。もう一度ログインしてください。",
  "auth.suspended": "このアカウントは停止されています。",
  "admin.self": "自分のアカウントにはできません。",
  "admin.suspend_admin": "管理者は停止できません。先に管理者を解除してください。",
  "admin.guest": "ゲストにはできません。",
};
