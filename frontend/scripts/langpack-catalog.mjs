// Writes the built-in language packs (src/i18n/messages/{ko,en,ja}) as JSON for the API, which checks
// language packs against them: which keys exist, and the placeholders each text has.
//   npm run langpack:catalog            write backend/Bytelog.Api/Langpacks/builtin-messages.json
//   npm run langpack:catalog -- --check exit 1 when that file is out of date
// Run with the unit tests' loader (it lets Node import the TypeScript sources), as the npm script does.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const OUT = fileURLToPath(new URL("../../backend/Bytelog.Api/Langpacks/builtin-messages.json", import.meta.url));
const { MESSAGES } = await import("../src/i18n/messages/index.ts");
const { catalogJson } = await import("../src/i18n/packs.ts");

const json = catalogJson(MESSAGES);
if (process.argv.includes("--check")) {
  let current = "";
  try { current = readFileSync(OUT, "utf8"); } catch { /* missing */ }
  if (current !== json) {
    console.error(`${OUT} is out of date: npm run langpack:catalog`);
    process.exit(1);
  }
  console.log("built-in language packs: up to date");
} else {
  writeFileSync(OUT, json);
  console.log(`wrote ${OUT}`);
}
