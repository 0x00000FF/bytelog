"use client";

import { useState } from "react";
import { Loading } from "@/components/Loading";
import { Icon, faCheck, faCircleExclamation, faFloppyDisk, faPlus, faSpinner, faXmark } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { PRESETS, PRESET_GROUPS, presetState, withPreset, withoutPreset, type CspPreset } from "./presets";
import { DIRECTIVES, full, same, saveCsp, splitErrors, useCspSettings, type Directive, type Sources } from "./shared";

const blank = (): Record<Directive, string> => Object.fromEntries(DIRECTIVES.map((d) => [d, ""])) as Record<Directive, string>;

/** Allowed origins per directive: presets for common services, then each directive's list. */
export function CspSources() {
  const { m, fmt, error: errorOf, errorText } = useI18n();
  const t = m.csp;
  const names: Record<string, string> = t.presetNames;
  const { settings: s, setSettings, loadError } = useCspSettings();
  const [edited, setEdited] = useState<Sources | null>(null);
  const [inputs, setInputs] = useState(blank);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const stored = full(s?.sources);
  const sources = edited ?? stored;
  const dirty = !!s && DIRECTIVES.some((d) => !same(sources[d], stored[d]));
  const pending = !s && !loadError && <Loading />;

  const change = (next: Sources, touched: Directive[]) => {
    setEdited(next);
    setSaved(false);
    setError(null);
    setFieldErrors((cur) => Object.fromEntries(Object.entries(cur).filter(([k]) => !touched.includes(k as Directive))));
  };

  const add = (d: Directive) => {
    const v = inputs[d].trim();
    if (!v) return;
    if (!sources[d].includes(v)) change({ ...sources, [d]: [...sources[d], v] }, [d]);
    setInputs({ ...inputs, [d]: "" });
  };
  const remove = (d: Directive, v: string) => change({ ...sources, [d]: sources[d].filter((x) => x !== v) }, [d]);
  const togglePreset = (p: CspPreset) => {
    const on = presetState(p, sources) !== "off";
    change(on ? withoutPreset(p, sources) : withPreset(p, sources), Object.keys(p.sources) as Directive[]);
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!s) return;
    setSaving(true);
    setError(null);
    setFieldErrors({});
    try {
      setSettings(await saveCsp(s.mode, sources));
      setEdited(null);
      setSaved(true);
    } catch (err) {
      const { fields, rest } = splitErrors(err, errorOf);
      setFieldErrors(fields);
      const msg = rest ?? errorText(err, m.common.saveFailed);
      if (msg.length > 0) setError(msg.join(" "));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form method="post" noValidate className="settings-list csp-settings" onSubmit={save}>
      {loadError && <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>}

      <section className="csp-presets">
        <h2>{t.presets}</h2>
        {s ? PRESET_GROUPS.map((g) => (
          <div key={g} className="csp-preset-group">
            <h3>{t.presetGroups[g]}</h3>
            <ul className="csp-preset-list">
              {PRESETS.filter((p) => p.group === g).map((p) => {
                const state = presetState(p, sources);
                return (
                  <li key={p.key} className={`csp-preset ${state}`} data-preset={p.key}>
                    <label>
                      <input
                        type="checkbox"
                        checked={state === "on"}
                        ref={(el) => { if (el) el.indeterminate = state === "partial"; }}
                        onChange={() => togglePreset(p)}
                      />
                      <span className="csp-preset-name">{names[p.key] ?? p.name}</span>
                    </label>
                    <dl className="csp-preset-sources">
                      {Object.entries(p.sources).map(([d, list]) => (
                        <div key={d}>
                          <dt>{t.directives[d as Directive]}</dt>
                          {(list ?? []).map((v) => <dd key={v}><code>{v}</code></dd>)}
                        </div>
                      ))}
                    </dl>
                  </li>
                );
              })}
            </ul>
          </div>
        )) : pending}
      </section>

      <section>
        <h2>{t.sources}</h2>
        {s ? (
          <ul className="setting-rows csp-directives">
            {DIRECTIVES.map((d) => (
              <li key={d} className="csp-directive" data-directive={d}>
                <div className="csp-directive-head">
                  <code>{d}</code>
                  <span>{t.directives[d]}</span>
                </div>
                {sources[d].length > 0 && (
                  <ul className="csp-chips">
                    {sources[d].map((v) => (
                      <li key={v} className="csp-chip">
                        <span>{v}</span>
                        <button type="button" className="chip-remove" aria-label={fmt(t.removeOf, { name: v })} onClick={() => remove(d, v)}>
                          <Icon icon={faXmark} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="csp-add">
                  <input
                    name={`add-${d}`}
                    aria-label={`${t.newSource}: ${d}`}
                    placeholder="https://"
                    inputMode="url"
                    value={inputs[d]}
                    onChange={(e) => setInputs({ ...inputs, [d]: e.target.value })}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(d); } }}
                    spellCheck={false}
                    autoComplete="off"
                    autoCapitalize="off"
                  />
                  <button type="button" className="secondary" disabled={!inputs[d].trim()} onClick={() => add(d)}>
                    <Icon icon={faPlus} /> {m.common.add}
                  </button>
                </div>
                {fieldErrors[d] && (
                  <ul className="error" role="alert">
                    {fieldErrors[d].map((x) => <li key={x}><Icon icon={faCircleExclamation} /> {x}</li>)}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        ) : pending}
      </section>

      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="actions csp-save-bar">
        <button type="submit" disabled={!s || saving || !dirty}>
          <Icon icon={saving ? faSpinner : faFloppyDisk} spin={saving} /> {m.common.save}
        </button>
        {saved && !dirty && <span className="saved-note"><Icon icon={faCheck} /> {m.site.saved}</span>}
      </div>
    </form>
  );
}
