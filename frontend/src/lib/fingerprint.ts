"use client";

/**
 * What this browser reports about itself, sent with every sign-in so the history can show it and
 * tell the same browser apart from a new one. Only signals that stay the same between visits are
 * collected (no window size, no clock), so the server's hash of them is stable.
 */
export type Fingerprint = Record<string, unknown>;

let cached: Promise<Fingerprint> | null = null;

/** Collected once per page; resolves within about a second even if a probe hangs. */
export function collectFingerprint(): Promise<Fingerprint> {
  cached ??= withTimeout(collect(), 1500).catch(() => ({}));
  return cached;
}

async function collect(): Promise<Fingerprint> {
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    userAgentData?: {
      brands?: { brand: string; version: string }[];
      mobile?: boolean;
      platform?: string;
      getHighEntropyValues?: (hints: string[]) => Promise<Record<string, unknown>>;
    };
  };
  const [canvas, audio, hints] = await Promise.all([
    canvasHash().catch(() => null),
    audioHash().catch(() => null),
    nav.userAgentData?.getHighEntropyValues?.(["architecture", "bitness", "model", "platformVersion", "fullVersionList", "wow64"])
      .catch(() => null) ?? Promise.resolve(null),
  ]);
  const media = (q: string) => (typeof matchMedia === "function" ? matchMedia(q).matches : null);
  return {
    userAgent: nav.userAgent,
    platform: nav.platform,
    languages: [...(nav.languages ?? [nav.language])],
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    screen: {
      width: screen.width,
      height: screen.height,
      colorDepth: screen.colorDepth,
      pixelRatio: Math.round(devicePixelRatio * 100) / 100,
    },
    hardware: {
      cores: nav.hardwareConcurrency ?? null,
      memoryGb: nav.deviceMemory ?? null,
      touchPoints: nav.maxTouchPoints ?? 0,
    },
    features: {
      cookies: nav.cookieEnabled,
      doNotTrack: nav.doNotTrack ?? null,
      pdfViewer: (nav as { pdfViewerEnabled?: boolean }).pdfViewerEnabled ?? null,
      webdriver: nav.webdriver ?? false,
      darkMode: media("(prefers-color-scheme: dark)"),
      reducedMotion: media("(prefers-reduced-motion: reduce)"),
      coarsePointer: media("(pointer: coarse)"),
    },
    webgl: webgl(),
    canvas,
    audio,
    fonts: fonts(),
    clientHints: nav.userAgentData
      ? { brands: nav.userAgentData.brands, mobile: nav.userAgentData.mobile, platform: nav.userAgentData.platform, ...(hints ?? {}) }
      : null,
  };
}

function webgl(): Record<string, unknown> | null {
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    if (!gl) return null;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    return {
      vendor: info ? gl.getParameter(info.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      version: gl.getParameter(gl.VERSION),
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    };
  } catch {
    return null;
  }
}

/** Text and shapes drawn on a canvas render a little differently per GPU, driver and font stack. */
async function canvasHash(): Promise<string | null> {
  const c = document.createElement("canvas");
  c.width = 280;
  c.height = 60;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.textBaseline = "top";
  ctx.font = "16px 'Arial'";
  ctx.fillStyle = "#f60";
  ctx.fillRect(100, 1, 62, 20);
  ctx.fillStyle = "#069";
  ctx.fillText("bytelog 지문 フィンガー ✓", 2, 15);
  ctx.fillStyle = "rgba(102, 204, 0, 0.7)";
  ctx.beginPath();
  ctx.arc(50, 40, 18, 0, Math.PI * 2);
  ctx.fill();
  return sha256(c.toDataURL());
}

/** An oscillator through a compressor, rendered offline: the samples differ slightly per audio stack. */
async function audioHash(): Promise<string | null> {
  const Ctx = (window as { OfflineAudioContext?: typeof OfflineAudioContext }).OfflineAudioContext;
  if (!Ctx) return null;
  const ctx = new Ctx(1, 5000, 44100);
  const osc = ctx.createOscillator();
  osc.type = "triangle";
  osc.frequency.value = 10000;
  const comp = ctx.createDynamicsCompressor();
  osc.connect(comp);
  comp.connect(ctx.destination);
  osc.start(0);
  const buffer = await ctx.startRendering();
  const data = buffer.getChannelData(0).slice(4500, 5000);
  let sum = 0;
  for (const v of data) sum += Math.abs(v);
  return sha256(sum.toFixed(10));
}

const FONT_PROBES = [
  "Apple SD Gothic Neo", "Malgun Gothic", "Nanum Gothic", "Noto Sans KR", "Hiragino Sans", "Yu Gothic", "Meiryo",
  "Noto Sans JP", "Helvetica Neue", "Segoe UI", "Roboto", "Ubuntu", "Cantarell", "Menlo", "Consolas", "Courier New",
];

/** Which of a few common fonts are installed, by comparing text widths against the fallbacks. */
function fonts(): string[] {
  const c = document.createElement("canvas").getContext("2d");
  if (!c) return [];
  const sample = "mmmmmmmmmmlli 가나다 あいう";
  const width = (font: string) => { c.font = `32px ${font}`; return c.measureText(sample).width; };
  const base = ["monospace", "serif", "sans-serif"].map((f) => [f, width(f)] as const);
  return FONT_PROBES.filter((name) => base.some(([fallback, w]) => width(`'${name}', ${fallback}`) !== w));
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);
}
