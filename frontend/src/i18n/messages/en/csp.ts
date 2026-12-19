import type { Messages } from "../ko";

export const csp: Messages["csp"] = {
  mode: "Mode",
  modes: { enforce: "Block", report: "Report only" },
  sources: "Allowed sources",
  directives: {
    "script-src": "Scripts",
    "style-src": "Styles",
    "img-src": "Images",
    "font-src": "Fonts",
    "connect-src": "Connections",
    "media-src": "Audio & video",
    "frame-src": "Embeds",
  },
  builtIn: "Built-in",
  newSource: "Source to add",
  removeOf: "Remove {name}",
  header: "Headers",
  reports: "Violation reports",
  noReports: "No violations reported.",
  refresh: "Refresh",
  clearAll: "Delete all",
  confirmClear: "Delete all violation reports?",
  allow: "Allow",
  allowOf: "Allow {name}",
  columns: { directive: "Directive", blocked: "Blocked source", page: "Page", count: "Count", lastSeen: "Last seen" },
  kinds: { inline: "inline", eval: "eval", "wasm-eval": "wasm-eval" },
};
