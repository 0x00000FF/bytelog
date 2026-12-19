import { plural } from "@/i18n/format";

/** Site pages: home, search, category, post, edit, history, write, login, register, not found. */
export const pages = {
  browse: "둘러보기",
  notFound: {
    title: "찾을 수 없습니다",
    home: "처음으로",
  },
  search: {
    results: plural("{n}건"),
  },
  write: {
    heading: "새 글",
  },
  register: {
    closed: "지금은 가입을 받지 않습니다.",
  },
  login: {
    externalFailed: "로그인하지 못했습니다.",
  },
  category: {
    fallbackTitle: "카테고리",
    breadcrumb: "상위 카테고리",
    subcategories: "하위 카테고리",
  },
  entry: {
    notFound: "찾을 수 없음",
    replyTitle: "댓글",
    protectedDescription: "비밀번호로 보호된 글",
  },
  edit: {
    post: "글 수정",
    reply: "댓글 수정",
  },
  history: {
    title: "기록",
    current: "현재",
    restore: "이 버전으로 되돌리기",
    restoreConfirm: "리비전 {n}(으)로 되돌릴까요?",
    restoreFailed: "되돌리지 못했습니다.",
    fields: {
      title: "제목",
      visibility: "공개 범위",
      category: "카테고리",
      tags: "태그",
      files: "첨부",
    },
  },
};
