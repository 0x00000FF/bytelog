import { plural } from "@/i18n/format";
import type { Messages } from "../ko";

export const doc: Messages["doc"] = {
  figure: "図",
  table: "表",
  code: "コード",
  video: "動画",
  references: "参考文献",
  backToCitation: "本文の引用箇所へ",
  copy: "コピー",
  copied: "コピーしました",
  copyCode: "コードをコピー",
  openVideo: "動画を見る",
  openImage: "拡大して見る",
  close: "閉じる",
  previous: "前の画像",
  next: "次の画像",
  zoomIn: "拡大",
  zoomOut: "縮小",
  zoomReset: "等倍",
  imageCount: "{n} / {total}",
  hashMismatch: "ファイルの SHA-256 が一致しないため、保存しませんでした。",
  fileUnavailable: "ファイルを読み込めませんでした。",
  taken: "撮影",
  videoMark: "動画",
  photos: plural("写真{n}枚"),
};
