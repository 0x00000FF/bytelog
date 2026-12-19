import { plural } from "@/i18n/format";

/** File cards (editor and page): download, SHA-256, collapsed previews. */
export const fileCard = {
  download: "내려받기",
  copySha: "SHA-256 복사",
  copied: "복사했습니다",
  hashing: "계산하는 중",
  preview: "미리 보기",
  contents: "파일 목록",
  play: "재생",
  hide: "접기",
  folder: "폴더",
  entries: plural("항목 {n}개"),
  truncated: plural("처음 {n}개만 표시"),
  pages: plural("{n}쪽"),
  morePages: "다음 쪽",
  textTruncated: "처음 {size}만 표시",
  loading: "불러오는 중",
  loadFailed: "미리 보기를 불러오지 못했습니다.",
};
