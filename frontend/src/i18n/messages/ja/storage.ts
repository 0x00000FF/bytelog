import type { Messages } from "../ko";
import { plural } from "@/i18n/format";

export const storage: Messages["storage"] = {
  disk: "ディスク",
  mount: "マウント先",
  device: "デバイス",
  chart: "ディスク使用量",
  bytelog: "bytelog",
  other: "その他",
  free: "空き容量",
  total: "合計",
  usage: "bytelog の使用量",
  uploads: "アップロードファイル",
  siteIcon: "サイトアイコン",
  geoIp: "GeoIP DB",
  files: plural("ファイル {n} 件"),
  database: "データベース",
  databaseSize: "DB サイズ",
  thumbnails: "サムネイルキャッシュ",
  linkPreviews: "リンクプレビューキャッシュ",
  codeEmbeds: "コード埋め込みキャッシュ",
  rest: "記事・ユーザー・記録",
};
