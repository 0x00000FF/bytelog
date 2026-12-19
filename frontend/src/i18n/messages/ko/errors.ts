/** API error codes ("code|arg0|arg1"); `{0}`, `{1}` are the code's arguments. */
export const errors = {
  // posts and comments
  "entry.visibility_invalid": "공개 범위는 공개, 링크공개, 보호됨, 비공개 중 하나여야 합니다.",
  "entry.title_required": "제목을 입력해 주세요.",
  "entry.title_too_long": "제목은 {0}자 이하여야 합니다.",
  "entry.body_too_long": "본문은 {0}자 이하여야 합니다.",
  "entry.empty": "본문을 쓰거나 첨부나 레퍼런스를 추가해 주세요.",
  "entry.owner_only": "블로그 주인만 새 글을 쓸 수 있습니다.",
  "entry.edit_forbidden": "글쓴이만 고칠 수 있습니다.",
  "entry.delete_forbidden": "글쓴이나 관리자만 지울 수 있습니다.",
  "reply.visibility": "댓글은 공개 또는 비공개만 고를 수 있습니다.",
  "reply.no_category": "댓글에는 카테고리를 정할 수 없습니다.",
  "reply.parent_invalid": "댓글을 달 글이 올바르지 않습니다.",
  "reply.parent_missing": "댓글을 달 글이 없습니다.",
  "comment.not_allowed": "지금은 이 계정으로 댓글을 쓸 수 없습니다.",
  "thread.protected": "보호된 글의 댓글은 글의 비밀번호로 암호화해야 합니다.",
  "thread.unprotected": "보호되지 않은 글의 댓글은 암호화할 수 없습니다.",
  "thread.replies_must_follow": "글의 보호 설정이 바뀌면 모든 댓글을 함께 다시 저장해야 합니다.",
  "thread.reply_mismatch": "다시 저장할 댓글이 이 글의 댓글과 맞지 않습니다.",
  "thread.reply_conflict": "그사이 댓글이 바뀌었습니다. 다시 시도해 주세요.",
  "thread.reply_invalid": "다시 저장할 댓글이 올바르지 않습니다.",
  "thread.too_many_replies": "한 번에 다시 저장할 댓글이 너무 많습니다.",
  "protection.invalid": "암호화 정보가 올바르지 않습니다.",
  "revision.not_restorable": "이 리비전으로 되돌릴 수 없습니다.",

  // guests
  "guest.disabled": "비회원 댓글을 받지 않습니다.",
  "guest.name": "이름을 {0}자 이하로 입력해 주세요.",
  "guest.email": "올바른 이메일 주소를 입력해 주세요.",
  "guest.reply_only": "비회원은 댓글만 쓸 수 있습니다.",
  "guest.visibility": "비회원 댓글은 공개로만 쓸 수 있습니다.",

  // tags and categories
  "tag.invalid": "올바르지 않은 태그입니다.",
  "tag.format": "태그에는 글자, 숫자, '-', '_'만 {0}자까지 쓸 수 있습니다.",
  "tag.too_many": "태그는 {0}개까지 달 수 있습니다.",
  "category.invalid": "올바르지 않은 카테고리입니다.",
  "category.not_found": "없는 카테고리입니다.",
  "category.name": "카테고리 이름을 {0}자 이하로 입력해 주세요.",
  "category.name_taken": "같은 이름의 카테고리가 있습니다.",
  "category.slug": "슬러그에는 글자, 숫자, '-', '_'만 {0}자까지 쓸 수 있습니다.",
  "category.slug_underivable": "이 이름으로는 슬러그를 만들 수 없습니다. 슬러그를 직접 입력해 주세요.",
  "category.slug_taken": "같은 슬러그의 카테고리가 있습니다.",
  "category.position": "순서는 {0}부터 {1} 사이여야 합니다.",

  // attachments
  "file.missing": "올릴 파일을 골라 주세요.",
  "file.too_large": "파일은 {0}MiB까지 올릴 수 있습니다.",
  "file.too_many": "첨부는 {0}개까지 할 수 있습니다.",
  "file.invalid": "올바르지 않은 첨부입니다.",
  "file.not_allowed": "직접 올린 첨부만 쓸 수 있습니다.",

  // references
  "reference.too_many": "레퍼런스는 {0}개까지 달 수 있습니다.",
  "reference.entry_invalid": "올바르지 않은 글 주소입니다.",
  "reference.label_too_long": "레퍼런스 이름은 {0}자 이하여야 합니다.",
  "reference.title_required": "레퍼런스 제목을 입력해 주세요.",
  "reference.url_required": "http(s)로 시작하는 URL을 입력해 주세요.",
  "reference.url": "URL은 http(s)로 시작해야 합니다.",
  "reference.authors_title_required": "저자와 제목을 입력해 주세요.",
  "reference.date": "날짜는 YYYY, YYYY-MM, YYYY-MM-DD 형식으로 입력해 주세요.",
  "reference.page_start_required": "끝 쪽을 쓰려면 시작 쪽도 입력해 주세요.",
  "reference.doi": "올바르지 않은 DOI입니다.",
  "reference.doi_or_url": "DOI와 URL 중 하나만 입력해 주세요.",
  "reference.too_long": "레퍼런스 항목이 너무 깁니다.",
  "reference.kind": "올바르지 않은 레퍼런스 종류입니다.",
  "reference.not_allowed": "참조한 글이 없거나 볼 수 없는 글입니다.",

  // lists and search
  "author.invalid": "올바르지 않은 글쓴이입니다.",
  "search.query_too_long": "검색어가 너무 깁니다.",
  "page.invalid": "페이지는 1부터 {0}, 페이지 크기는 1부터 {1} 사이여야 합니다.",

  // accounts
  "auth.username_format": "사용자 이름은 글자, 숫자, '_'로 {0}~{1}자여야 합니다.",
  "auth.password_length": "비밀번호는 {0}~{1}자여야 합니다.",
  "auth.username_taken": "이미 쓰이는 사용자 이름입니다.",
  "auth.registration_closed": "지금은 가입을 받지 않습니다.",
  "auth.wrong_credentials": "사용자 이름이나 비밀번호가 맞지 않습니다.",
  "auth.too_many_attempts": "로그인에 너무 많이 실패했습니다.",
  "auth.unavailable": "지금은 로그인할 수 없습니다. 잠시 후 다시 시도해 주세요.",

  // profile
  "profile.name_too_long": "이름은 {0}자 이하여야 합니다.",
  "profile.bio_too_long": "소개는 {0}자 이하여야 합니다.",
  "profile.avatar_invalid": "프로필 사진은 직접 올린 PNG, JPEG, GIF, WebP 이미지여야 합니다.",
  "profile.avatar_too_large": "프로필 사진은 {0}MiB까지 쓸 수 있습니다.",

  // drafts
  "draft.target_invalid": "올바르지 않은 임시저장입니다.",
  "draft.invalid": "올바르지 않은 임시저장입니다.",
  "draft.too_many": "임시저장은 {0}개까지 할 수 있습니다.",
  "draft.too_large": "임시저장이 너무 큽니다.",

  // admin
  "admin.bulk_ids": "글을 1개에서 {0}개까지 골라 주세요.",
  "sns.unknown_provider": "알 수 없는 SNS입니다.",
  "sns.client_id": "Client ID를 확인해 주세요.",
  "sns.client_secret": "Client Secret을 확인해 주세요.",
  "sns.client_secret_required": "Client Secret을 입력해 주세요.",

  // requests
  "request.header_missing": "요청이 올바르지 않습니다.",
  "site.name": "사이트 이름을 1~{0}자로 입력해 주세요.",
  "site.description": "사이트 소개는 {0}자 이하여야 합니다.",
  "site.url": "사이트 주소는 http(s)로 시작하는 주소여야 합니다.",
  "site.post_policy": "글쓰기 권한이 올바르지 않습니다.",
  "site.retention": "보존 기간은 {0}~{1}일이어야 합니다.",
  "account.no_password": "이 계정은 비밀번호를 쓰지 않습니다.",
  "auth.wrong_password": "비밀번호가 맞지 않습니다.",
  "auth.password_same": "지금과 다른 비밀번호를 입력해 주세요.",
  "auth.2fa_invalid": "인증 코드가 맞지 않습니다.",
  "auth.2fa_no_setup": "2단계 인증 설정을 다시 시작해 주세요.",
  "auth.2fa_expired": "시간이 지났습니다. 다시 로그인해 주세요.",
  "auth.suspended": "정지된 계정입니다.",
  "admin.self": "자기 계정에는 할 수 없습니다.",
  "admin.suspend_admin": "관리자는 정지할 수 없습니다. 먼저 관리자에서 해제해 주세요.",
  "admin.guest": "비회원에게는 할 수 없습니다.",
};
