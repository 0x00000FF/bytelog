"use client";

import { SubForm } from "./popovers";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import type { Block } from "@/lib/doc/schema";
import { KO_LENGTHS, ZH_LENGTHS, type KoLength, type LoremLang } from "@/lib/doc/lorem";
import { Icon, faArrowsRotate, faPlus } from "../icons";
import { Select } from "../Select";
import { loremBlocks, loremPreview, type KoForm, type LoremOptions, type ZhLength } from "./lorem-blocks";
import "@/styles/editor-lorem.css";

const LANGS: { value: LoremLang; label: string }[] = [
  { value: "ko", label: "한국어" }, { value: "ja", label: "日本語" }, { value: "zh", label: "中文" }, { value: "en", label: "English" },
];

type Settings = {
  ko: Extract<LoremOptions, { lang: "ko" }>;
  ja: Extract<LoremOptions, { lang: "ja" }>;
  zh: Extract<LoremOptions, { lang: "zh" }>;
  en: Extract<LoremOptions, { lang: "en" }>;
};
const DEFAULTS: Settings = {
  ko: { lang: "ko", count: 3, length: "medium", form: "paragraphs", cut: 0, columns: 3 },
  ja: { lang: "ja", mode: "paragraphs", count: 3, sample: false },
  zh: { lang: "zh", length: 300 },
  en: { lang: "en", count: 3 },
};

/** Placeholder text in four languages, previewed, inserted as blocks. */
export function LoremPopover({ anchor, defaultLang, onInsert, onClose }: {
  anchor: { left: number; top: number };
  defaultLang: LoremLang;
  onInsert: (blocks: Block[]) => void;
  onClose: () => void;
}) {
  const { m, fmt } = useI18n();
  const t = m.editor.lorem;
  const root = useRef<HTMLDivElement>(null);
  const [lang, setLang] = useState<LoremLang>(defaultLang);
  const [settings, setSettings] = useState<Settings>(DEFAULTS);
  const [blocks, setBlocks] = useState<Block[]>(() => loremBlocks(DEFAULTS[defaultLang]));

  useEffect(() => {
    const away = (e: PointerEvent) => {
      const target = e.target as Element;
      // Select lists render inside the popover; anything else outside closes it.
      if (root.current && !root.current.contains(target)) onClose();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [onClose]);

  const regenerate = (l: LoremLang, s: Settings) => setBlocks(loremBlocks(s[l]));
  const chooseLang = (l: LoremLang) => { setLang(l); regenerate(l, settings); };
  function set<L extends LoremLang>(l: L, patch: Partial<Settings[L]>) {
    const next = { ...settings, [l]: { ...settings[l], ...patch } } as Settings;
    setSettings(next);
    regenerate(l, next);
  }
  const num = (value: number, min: number, max: number, onChange: (n: number) => void, label: string) => (
    <div className="ed-lorem-field">
      <span>{label}</span>
      <input type="number" min={min} max={max} value={value} aria-label={label}
        onChange={(e) => {
          const n = e.target.valueAsNumber;
          if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, Math.round(n))));
        }} />
    </div>
  );

  const ko = settings.ko, ja = settings.ja, zh = settings.zh, en = settings.en;
  const koCountLabel = ko.form === "paragraphs" ? t.paragraphs : ko.form === "table" ? t.rows : t.items;

  return (
    <SubForm divRef={root} className="ed-popover ed-lorem ed-keep-focus" style={{ left: anchor.left, top: anchor.top }}
      role="dialog" aria-label={t.title}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } }}
      onSubmit={() => onInsert(blocks)}>
      <div className="ed-lorem-options">
        <div className="ed-lorem-field">
          <span>{t.language}</span>
          <Select<LoremLang> label={t.language} value={lang} onChange={chooseLang}
            options={LANGS.map((x) => ({ value: x.value, label: x.label, lang: x.value }))} />
        </div>

        {lang === "ko" && (
          <>
            <div className="ed-lorem-field">
              <span>{t.form}</span>
              <Select<KoForm> label={t.form} value={ko.form} onChange={(form) => set("ko", { form })}
                options={(Object.keys(t.forms) as KoForm[]).map((f) => ({ value: f, label: t.forms[f] }))} />
            </div>
            {num(ko.count, 1, 10, (count) => set("ko", { count }), koCountLabel)}
            {ko.form === "table" && num(ko.columns ?? 3, 1, 8, (columns) => set("ko", { columns }), t.columns)}
            {ko.form === "paragraphs" && (
              <div className="ed-lorem-field">
                <span>{t.length}</span>
                <Select<KoLength> label={t.length} value={ko.length} onChange={(length) => set("ko", { length })}
                  options={(Object.keys(KO_LENGTHS) as KoLength[]).map((l) => ({ value: l, label: t.lengths[l] }))} />
              </div>
            )}
            {ko.form !== "table" && ko.form !== "definitions" && num(ko.cut, 0, 10000, (cut) => set("ko", { cut }), t.cut)}
          </>
        )}

        {lang === "ja" && (
          <>
            <div className="ed-lorem-field">
              <span>{t.mode}</span>
              <Select<typeof ja.mode> label={t.mode} value={ja.mode} onChange={(mode) => set("ja", { mode })}
                options={(Object.keys(t.modes) as (typeof ja.mode)[]).map((x) => ({ value: x, label: t.modes[x] }))} />
            </div>
            {num(ja.count, 1, ja.mode === "words" ? 500 : ja.mode === "sentences" ? 50 : 10, (count) => set("ja", { count }), t.count)}
            {ja.mode !== "words" && (
              <label className="check ed-lorem-check">
                <input type="checkbox" checked={ja.sample} onChange={(e) => set("ja", { sample: e.target.checked })} />
                {t.sample}
              </label>
            )}
          </>
        )}

        {lang === "zh" && (
          <div className="ed-lorem-field">
            <span>{t.chars}</span>
            <Select<`${ZhLength}`> label={t.chars} value={`${zh.length}` as `${ZhLength}`}
              onChange={(v) => set("zh", { length: Number(v) as ZhLength })}
              options={ZH_LENGTHS.map((n) => ({ value: `${n}` as `${ZhLength}`, label: fmt(t.charsValue, { n }) }))} />
          </div>
        )}

        {lang === "en" && num(en.count, 1, 10, (count) => set("en", { count }), t.paragraphs)}
      </div>

      <div className="ed-lorem-preview" lang={lang} aria-label={t.preview}>{loremPreview(blocks)}</div>

      <div className="ed-popover-actions">
        <button type="button" className="secondary" onClick={() => regenerate(lang, settings)}>
          <Icon icon={faArrowsRotate} /> {t.regenerate}
        </button>
        <button type="button" data-submit><Icon icon={faPlus} /> {t.insert}</button>
      </div>
    </SubForm>
  );
}
