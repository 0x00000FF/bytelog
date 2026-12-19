import { plural } from "@/i18n/format";

/** Admin → 저장 공간: the disk, the database. */
export const storage = {
  disk: "디스크",
  mount: "마운트 위치",
  device: "장치",
  chart: "디스크 사용량",
  bytelog: "bytelog",
  other: "다른 용도",
  free: "남은 공간",
  total: "전체",
  usage: "bytelog 사용량",
  uploads: "업로드 파일",
  siteIcon: "사이트 아이콘",
  geoIp: "GeoIP DB",
  files: plural("파일 {n}개"),
  database: "데이터베이스",
  databaseSize: "DB 크기",
  thumbnails: "썸네일 캐시",
  linkPreviews: "링크 미리보기 캐시",
  codeEmbeds: "코드 임베드 캐시",
  rest: "글·사용자·기록",
};
