"use client";

import { createContext, useContext, useEffect, useRef } from "react";
import { useI18n } from "@/i18n/client";
import { ApiError } from "@/lib/api-client";
import type { CaptchaConfig } from "@/lib/types";

type Place = "comments" | "guestbook";

const Scope = createContext<CaptchaConfig | null>(null);

/** The challenge guests answer in this part of the page (comments or the guestbook), if the admin asks for one there. */
export function CaptchaScope({ config, place, children }: { config: CaptchaConfig | null | undefined; place: Place; children: React.ReactNode }) {
  return <Scope.Provider value={config && config[place] ? config : null}>{children}</Scope.Provider>;
}

export const useCaptcha = () => useContext(Scope);

/** What the three widgets' scripts have in common (explicit rendering). */
interface WidgetApi {
  render(el: HTMLElement, options: Record<string, unknown>): string | number;
  reset(id?: string | number): void;
  remove?(id: string | number): void;
}

const SCRIPTS: Record<CaptchaConfig["provider"], { src: (onload: string, lang: string) => string; global: string }> = {
  turnstile: {
    src: (onload) => `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=${onload}`,
    global: "turnstile",
  },
  hcaptcha: {
    src: (onload, lang) => `https://js.hcaptcha.com/1/api.js?render=explicit&recaptchacompat=off&onload=${onload}&hl=${encodeURIComponent(lang)}`,
    global: "hcaptcha",
  },
  recaptcha: {
    src: (onload, lang) => `https://www.google.com/recaptcha/api.js?render=explicit&onload=${onload}&hl=${encodeURIComponent(lang)}`,
    global: "grecaptcha",
  },
};

const loading = new Map<string, Promise<WidgetApi>>();

/** The provider's script, loaded once per page (scripts our own scripts add are allowed by the policy's 'strict-dynamic'). */
function load(provider: CaptchaConfig["provider"], lang: string): Promise<WidgetApi> {
  const known = loading.get(provider);
  if (known) return known;
  const { src, global } = SCRIPTS[provider];
  const onload = `__bytelogCaptcha_${provider}`;
  const promise = new Promise<WidgetApi>((resolve, reject) => {
    const w = window as unknown as Record<string, unknown>;
    w[onload] = () => resolve(w[global] as WidgetApi);
    const script = document.createElement("script");
    script.src = src(onload, lang);
    script.async = true;
    script.onerror = () => {
      loading.delete(provider);
      script.remove();
      reject(new Error("captcha script"));
    };
    document.head.appendChild(script);
  });
  loading.set(provider, promise);
  return promise;
}

function colorScheme(): "light" | "dark" {
  const forced = document.documentElement.dataset.theme;
  if (forced === "light" || forced === "dark") return forced;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/**
 * The challenge: the provider's widget, reporting its answer (null when there is none or it ran out).
 * An answer is good for one submission: bump `round` to ask for a new one.
 */
export function CaptchaWidget({ config, onToken, round }: { config: CaptchaConfig; onToken: (token: string | null) => void; round: number }) {
  const { locale } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const widget = useRef<{ api: WidgetApi; id: string | number } | null>(null);
  const report = useRef(onToken);
  useEffect(() => { report.current = onToken; }, [onToken]);

  useEffect(() => {
    let gone = false;
    const el = host.current;
    if (!el) return;
    load(config.provider, locale).then((api) => {
      if (gone) return;
      const slot = document.createElement("div");
      el.replaceChildren(slot);
      const id = api.render(slot, {
        sitekey: config.siteKey,
        theme: colorScheme(),
        ...(config.provider === "turnstile" ? { language: locale } : {}),
        callback: (token: string) => report.current(token),
        "expired-callback": () => report.current(null),
        "error-callback": () => report.current(null),
      });
      widget.current = { api, id };
    }, () => {});
    return () => {
      gone = true;
      const w = widget.current;
      widget.current = null;
      if (w) try { w.api.remove?.(w.id); } catch { /* already gone */ }
      el.replaceChildren();
      report.current(null);
    };
  }, [config.provider, config.siteKey, locale]);

  useEffect(() => {
    if (round === 0) return;
    const w = widget.current;
    if (w) try { w.api.reset(w.id); } catch { /* not rendered yet */ }
    report.current(null);
  }, [round]);

  return <div ref={host} className="captcha" data-provider={config.provider} />;
}

/**
 * After a failed submission: the answer is still good when the entry was turned down for something
 * checked before the challenge (the server asks the provider last).
 */
export const answerStillGood = (err: unknown) =>
  err instanceof ApiError && err.status === 400 && !(err.problem.errors && "captcha" in err.problem.errors);
