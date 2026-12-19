// Resolve hook for unit tests: lets Node (with its built-in type stripping) import our TypeScript
// sources as the app does: extensionless relative imports and "@/..." paths.
import { existsSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = new URL("../../src/", import.meta.url);
const EXTENSIONS = [".ts", ".tsx", ".mts", "/index.ts"];

function candidate(url) {
  const path = fileURLToPath(url);
  if (existsSync(path) && statSync(path).isFile()) return url;
  for (const ext of EXTENSIONS) {
    const p = path + ext;
    if (existsSync(p)) return pathToFileURL(p).href;
  }
  return null;
}

export async function resolve(specifier, context, next) {
  let url = null;
  if (specifier.startsWith("@/")) url = new URL(specifier.slice(2), SRC).href;
  else if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:"))
    url = new URL(specifier, context.parentURL).href;
  if (url) {
    const found = candidate(url);
    if (found) return next(found, context);
  }
  return next(specifier, context);
}

// Our sources use ES module syntax; say so, instead of letting Node guess (and warn) per file.
export async function load(url, context, next) {
  if (url.startsWith("file:") && /\.m?ts$/.test(url) && !url.includes("/node_modules/"))
    return next(url, { ...context, format: "module-typescript" });
  return next(url, context);
}
