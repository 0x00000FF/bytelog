import { Liquid, Tag, type Emitter, type TagToken, type TopLevelToken } from "liquidjs";

/**
 * The Liquid engine theme templates run in (lib/theme-templates), on its own so the tests can hold
 * it to its limits. Templates come only from `sources` (the theme's own files; no file system),
 * objects show only their own properties (no prototypes, no constructors), every {{ output }} is
 * HTML-escaped, filters must exist, and parsing, render time and memory are capped.
 * `raw` escapes like everything else. `{% slot "name" %}` marks where the core puts one of its
 * parts, with a key that changes every render (`slotKey`), so neither printed text nor a template
 * that captures a marker can make one that holds.
 */
export function makeLiquid(sources: Record<string, string>, slotKey: () => string): Liquid {
  class SlotTag extends Tag {
    private slotName: string;
    constructor(token: TagToken, remain: TopLevelToken[], liquid: Liquid) {
      super(token, remain, liquid);
      const m = /^\s*["']([a-z][a-z0-9-]{0,31})["']\s*$/.exec(token.args);
      if (!m) throw new Error(`slot: expected a quoted name, got ${token.args.slice(0, 40)}`);
      this.slotName = m[1];
    }
    *render(_ctx: unknown, emitter: Emitter): Generator<unknown, void, unknown> {
      emitter.write(`<bytelog-slot data-k="${slotKey()}" data-name="${this.slotName}"></bytelog-slot>`);
    }
  }
  const liquid = new Liquid({
    templates: sources,
    outputEscape: "escape",
    ownPropertyOnly: true,
    strictFilters: true,
    strictVariables: false,
    jsTruthy: false,
    cache: true,
    parseLimit: 200_000,
    renderLimit: 40,
    memoryLimit: 2_000_000,
    timezoneOffset: "Asia/Seoul",
  });
  liquid.registerTag("slot", SlotTag);
  // No unescaped output at all: `raw` is an ordinary filter here, so its result is escaped too.
  liquid.registerFilter("raw", (v: unknown) => v);
  return liquid;
}
