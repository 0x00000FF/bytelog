import type { ArchiveListing, FileRef } from "@/lib/doc/schema";

export type PreviewKind = "archive" | "pdf" | "text" | "audio" | "video";

/** Text previews read at most this much of the file. */
export const TEXT_PREVIEW_BYTES = 256 * 1024;

const TEXT_EXTENSIONS = new Set([
  "txt", "text", "log", "md", "markdown", "rst", "csv", "tsv", "json", "jsonl", "ndjson", "xml", "yml", "yaml", "toml",
  "ini", "cfg", "conf", "env", "properties", "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd", "c", "h", "cc", "cpp",
  "cxx", "hpp", "hh", "cs", "css", "scss", "less", "diff", "patch", "go", "graphql", "gql", "java", "js", "mjs", "cjs",
  "jsx", "ts", "tsx", "mts", "cts", "kt", "kts", "lua", "mk", "m", "mm", "pl", "pm", "php", "py", "r", "rb", "rs",
  "sql", "swift", "vb", "wat", "html", "htm", "svg", "xhtml", "vue", "svelte", "dart", "scala", "clj", "ex", "exs",
  "erl", "hs", "ml", "fs", "zig", "nim", "tex", "bib", "gradle", "cmake", "proto", "tf", "lock", "gitignore",
  "editorconfig", "dockerignore",
]);
const TEXT_NAMES = new Set(["makefile", "dockerfile", "readme", "license", "copying", "changelog", "authors", "gemfile", "rakefile", "procfile"]);
const TEXT_TYPES = new Set(["application/json", "application/xml", "application/javascript", "application/x-sh", "application/toml", "application/yaml"]);

const AUDIO_TYPES = new Set(["audio/mpeg", "audio/mp4", "audio/ogg", "audio/wav", "audio/x-wav", "audio/wave", "audio/webm", "audio/flac", "audio/aac"]);
const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/ogg", "video/quicktime"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "m4a", "ogg", "oga", "opus", "wav", "flac", "aac", "weba"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "m4v", "webm", "ogv", "mov"]);

const extOf = (name: string) => {
  const base = name.toLowerCase().split("/").pop() ?? "";
  return base.includes(".") ? base.slice(base.lastIndexOf(".") + 1) : "";
};

/** What a file block can show when expanded; null when it is only a download. */
export function previewKind(file: FileRef, archive?: ArchiveListing): PreviewKind | null {
  if (archive) return "archive";
  const type = (file.type || "").toLowerCase().split(";")[0].trim();
  const ext = extOf(file.name);
  const base = file.name.toLowerCase().split("/").pop() ?? "";
  if (type === "application/pdf" || ext === "pdf") return "pdf";
  if (AUDIO_TYPES.has(type) || (type.startsWith("audio/") && AUDIO_EXTENSIONS.has(ext)) || AUDIO_EXTENSIONS.has(ext)) return "audio";
  if (VIDEO_TYPES.has(type) || VIDEO_EXTENSIONS.has(ext)) return "video";
  if (type.startsWith("text/") || TEXT_TYPES.has(type) || TEXT_EXTENSIONS.has(ext) || TEXT_NAMES.has(base) || (base.startsWith(".") && !base.slice(1).includes(".")))
    return "text";
  return null;
}

/** The kind for the card's icon (images included, which have no preview here). */
export function iconKind(file: FileRef, archive?: ArchiveListing): PreviewKind | "image" | "file" {
  const kind = previewKind(file, archive);
  if (kind) return kind;
  if ((file.type || "").startsWith("image/")) return "image";
  if (/\.(zip|tar|tgz|gz|7z|rar|bz2|xz)$/i.test(file.name)) return "archive";
  return "file";
}
