import { common, createLowlight } from "lowlight";

/**
 * Code highlighting for the editor and the published page alike: highlight.js grammars through
 * lowlight (no DOM, no eval), styled by the Visual Studio themes (vs light, vs2015 dark) under
 * `.hljs`. "plaintext" means no highlighting.
 */
export const lowlight = createLowlight(common);

/** Languages a code block can name, "plaintext" first. */
export const LANGUAGES: string[] = ["plaintext", ...lowlight.listLanguages().filter((l) => l !== "plaintext").sort()];

/** Display names for the language picker. */
const NAMES: Record<string, string> = {
  plaintext: "Plain text", arduino: "Arduino", bash: "Bash", c: "C", cpp: "C++", csharp: "C#", css: "CSS", diff: "Diff",
  go: "Go", graphql: "GraphQL", ini: "INI / TOML", java: "Java", javascript: "JavaScript", json: "JSON", kotlin: "Kotlin",
  less: "Less", lua: "Lua", makefile: "Makefile", markdown: "Markdown", objectivec: "Objective-C", perl: "Perl", php: "PHP",
  "php-template": "PHP template", python: "Python", "python-repl": "Python REPL", r: "R", ruby: "Ruby", rust: "Rust",
  scss: "SCSS", shell: "Shell session", sql: "SQL", swift: "Swift", typescript: "TypeScript", vbnet: "VB.NET",
  wasm: "WebAssembly", xml: "HTML / XML", yaml: "YAML",
};
export const languageName = (lang: string) => NAMES[lang] ?? lang;

export const isLanguage = (lang: string) => LANGUAGES.includes(lang);

/** A file name's language, for previews of text files ("plaintext" when unknown). */
export function languageOfFile(name: string): string {
  const lower = name.toLowerCase();
  const base = lower.split("/").pop() ?? lower;
  if (base === "makefile" || base === "gnumakefile") return "makefile";
  if (base === "dockerfile") return "bash";
  const ext = base.includes(".") ? base.slice(base.lastIndexOf(".") + 1) : "";
  const byExt: Record<string, string> = {
    sh: "bash", bash: "bash", zsh: "bash", c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp",
    cs: "csharp", css: "css", diff: "diff", patch: "diff", go: "go", graphql: "graphql", gql: "graphql", ini: "ini",
    toml: "ini", cfg: "ini", conf: "ini", java: "java", js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
    json: "json", kt: "kotlin", kts: "kotlin", less: "less", lua: "lua", mk: "makefile", md: "markdown", markdown: "markdown",
    m: "objectivec", mm: "objectivec", pl: "perl", pm: "perl", php: "php", py: "python", r: "r", rb: "ruby", rs: "rust",
    scss: "scss", sql: "sql", swift: "swift", ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
    vb: "vbnet", wat: "wasm", html: "xml", htm: "xml", xml: "xml", svg: "xml", xhtml: "xml", yml: "yaml", yaml: "yaml",
  };
  return byExt[ext] ?? "plaintext";
}

/** A highlighted token run: text plus the hljs classes that apply to it (outermost first). */
export interface Token { text: string; classes: string[] }

type HastNode = { type: string; value?: string; properties?: { className?: string[] }; children?: HastNode[] };

/** Code as a flat list of tokens (for decorations and for rendering without innerHTML). */
export function tokens(code: string, language: string): Token[] {
  if (!code) return [];
  if (language === "plaintext" || !lowlight.registered(language)) return [{ text: code, classes: [] }];
  const out: Token[] = [];
  const walk = (node: HastNode, classes: string[]) => {
    if (node.type === "text") { if (node.value) out.push({ text: node.value, classes }); return; }
    const own = node.properties?.className ?? [];
    for (const child of node.children ?? []) walk(child, own.length ? [...classes, ...own] : classes);
  };
  walk(lowlight.highlight(language, code) as unknown as HastNode, []);
  return out;
}
