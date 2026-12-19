import type { Messages } from "../ko";
import { plural } from "@/i18n/format";

export const storage: Messages["storage"] = {
  disk: "Disk",
  mount: "Mounted at",
  device: "Device",
  chart: "Disk usage",
  bytelog: "bytelog",
  other: "Other",
  free: "Free",
  total: "Total",
  usage: "bytelog usage",
  uploads: "Uploads",
  siteIcon: "Site icon",
  geoIp: "GeoIP database",
  files: plural("{n} files", "{n} file"),
  database: "Database",
  databaseSize: "Database size",
  thumbnails: "Thumbnail cache",
  linkPreviews: "Link preview cache",
  codeEmbeds: "Code embed cache",
  rest: "Posts, users and logs",
};
