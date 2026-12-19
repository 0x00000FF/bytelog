import { plural } from "@/i18n/format";

/** Post documents on the page: captions, references, code, images and the lightbox. */
export const doc = {
  figure: "그림",
  table: "표",
  code: "코드",
  video: "영상",
  references: "참고 문헌",
  backToCitation: "본문의 인용 위치로",
  copy: "복사",
  copied: "복사했습니다",
  copyCode: "코드 복사",
  openVideo: "영상 보기",
  openImage: "이미지 크게 보기",
  close: "닫기",
  previous: "이전 이미지",
  next: "다음 이미지",
  zoomIn: "확대",
  zoomOut: "축소",
  zoomReset: "원래 크기",
  imageCount: "{n} / {total}",
  hashMismatch: "파일의 SHA-256이 일치하지 않아 저장하지 않았습니다.",
  fileUnavailable: "파일을 불러오지 못했습니다.",
  taken: "촬영",
  videoMark: "동영상",
  photos: plural("사진 {n}장"),
};
