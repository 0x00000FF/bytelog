"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Icon, faCheck, faChevronDown } from "./icons";

export interface SelectOption<T extends string> {
  value: T;
  label: React.ReactNode;
  /** Plain text for type-ahead when `label` is not a string. */
  text?: string;
  lang?: string;
  /** Listed but not choosable. */
  disabled?: boolean;
}

/**
 * A dropdown in the site's style (a listbox, not the browser's <select>). Keyboard: arrows,
 * Home/End, Enter or Space to pick, Escape to close, letters to jump.
 */
export function Select<T extends string>({ value, options, onChange, label, className, prefix, variant = "field", chevron = true }: {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  /** Accessible name. */
  label: string;
  className?: string;
  /** Shown before the current value, e.g. an icon. */
  prefix?: React.ReactNode;
  /** "field" looks like an input; "plain" is borderless (header). */
  variant?: "field" | "plain";
  /** The down arrow on the button (left out where the prefix icon already says it's a menu). */
  chevron?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const selectedIndex = Math.max(0, options.findIndex((o) => o.value === value));
  const current = options[selectedIndex];

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    list.current?.focus();
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const show = () => { setActive(selectedIndex); setOpen(true); };
  const pick = (i: number) => {
    if (options[i]?.disabled) return;
    setOpen(false);
    trigger.current?.focus();
    if (options[i] && !options[i].disabled && options[i].value !== value) onChange(options[i].value);
  };
  const textOf = (o: SelectOption<T>) => (o.text ?? (typeof o.label === "string" ? o.label : String(o.value))).toLowerCase();

  function onListKey(e: React.KeyboardEvent) {
    const last = options.length - 1;
    const move: Record<string, number> = {
      ArrowDown: Math.min(last, active + 1), ArrowUp: Math.max(0, active - 1), Home: 0, End: last,
      PageDown: Math.min(last, active + 5), PageUp: Math.max(0, active - 5),
    };
    if (e.key in move) { e.preventDefault(); setActive(move[e.key]); return; }
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(active); return; }
    if (e.key === "Escape") { e.preventDefault(); setOpen(false); trigger.current?.focus(); return; }
    if (e.key === "Tab") { setOpen(false); return; }
    if (e.key.length === 1 && /\S/.test(e.key)) {
      const k = e.key.toLowerCase();
      const order = [...options.keys()].map((i) => (active + 1 + i) % options.length);
      const hit = order.find((i) => textOf(options[i]).startsWith(k));
      if (hit !== undefined) setActive(hit);
    }
  }

  return (
    <div ref={root} className={`select select-${variant}${open ? " open" : ""}${className ? ` ${className}` : ""}`}>
      <button
        ref={trigger}
        type="button"
        className="select-trigger"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => {
          if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) { e.preventDefault(); show(); }
        }}
      >
        {prefix}
        <span className="select-value" lang={current?.lang}>{current?.label}</span>
        {chevron && <Icon icon={faChevronDown} className="select-chevron" />}
      </button>
      {open && (
        <ul
          ref={list}
          id={`${id}-list`}
          role="listbox"
          tabIndex={-1}
          aria-label={label}
          aria-activedescendant={`${id}-${active}`}
          className="select-list"
          onKeyDown={onListKey}
        >
          {options.map((o, i) => (
            <li
              key={o.value}
              id={`${id}-${i}`}
              data-index={i}
              role="option"
              aria-selected={o.value === value}
              aria-disabled={o.disabled || undefined}
              lang={o.lang}
              className={i === active ? "active" : undefined}
              onPointerEnter={() => setActive(i)}
              onClick={() => pick(i)}
            >
              <span>{o.label}</span>
              {o.value === value && <Icon icon={faCheck} className="select-check" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
