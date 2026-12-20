import { plural } from "@/i18n/format";

/** Composer, reference editor, tag input, drafts. */
export const composer = {
  visibility: "공개 범위",
  noCategory: "카테고리 없음",
  title: "제목",
  titleOptional: "제목 (선택)",
  body: "본문",
  comment: "댓글",
  attachFile: "파일 첨부",
  removeAttachment: "첨부 제거",
  newFile: "새 파일",
  droppedFiles: plural("기존 첨부 {n}개가 빠집니다."),
  passwordConfirm: "비밀번호 확인",
  passwordRequired: "비밀번호를 입력하세요.",
  passwordTooShort: "비밀번호는 8자 이상이어야 합니다.",
  passwordMismatch: "비밀번호 확인이 일치하지 않습니다.",
  uploading: "올리는 중: {name}",
  saving: "저장하는 중…",
  publish: "발행",
  postComment: "댓글 달기",
  openFailed: "열지 못했습니다.",
  schedule: {
    option: "예약",
    at: "공개 일시",
    past: "예약 시각은 지금 이후여야 합니다.",
  },
  republish: {
    message: "등록 일자를 지금으로 바꿀까요?",
    now: "지금으로 바꾸기",
    keep: "그대로 두기",
  },
  draft: {
    offer: "임시저장 · {date}",
    load: "불러오기",
    discard: "버리기",
    save: "임시저장",
    savedAt: "임시저장 {date}",
    saveFailed: "임시저장하지 못했습니다.",
    loadFailed: "임시저장본을 불러오지 못했습니다.",
  },
  tag: {
    add: "태그 추가",
    remove: "{tag} 태그 삭제",
    invalid: "‘{tag}’은(는) 태그로 쓸 수 없습니다.",
  },
};
