"use client";

import { useState } from "react";
import { Loading } from "@/components/Loading";
import { Icon, faCheck, faCircleExclamation, faFloppyDisk, faSpinner } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { MODES, full, saveCsp, useCspSettings, type Mode } from "./shared";

/** How the policy applies (enforce / report only) and the header it produces. */
export function CspPolicy() {
  const { m, errorText } = useI18n();
  const t = m.csp;
  const { settings: s, setSettings, loadError } = useCspSettings();
  const [mode, setMode] = useState<Mode | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const current = mode ?? s?.mode ?? "enforce";
  const dirty = !!s && current !== s.mode;
  const pending = !s && !loadError && <Loading />;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!s) return;
    setSaving(true);
    setError(null);
    try {
      setSettings(await saveCsp(current, full(s.sources)));
      setMode(null);
      setSaved(true);
    } catch (err) {
      setError(errorText(err, m.common.saveFailed).join(" "));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {loadError && <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>}
      <form method="post" noValidate className="settings-list csp-settings" onSubmit={save}>
        <section>
          <h2>{t.mode}</h2>
          {s ? (
            <fieldset className="visibility-picker csp-mode">
              <legend className="sr-only">{t.mode}</legend>
              {MODES.map((x) => (
                <label key={x} className={current === x ? "selected" : ""}>
                  <input type="radio" name="csp-mode" value={x} checked={current === x}
                    onChange={() => { setMode(x); setSaved(false); setError(null); }} />
                  {t.modes[x]}
                </label>
              ))}
            </fieldset>
          ) : pending}
        </section>
        {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
        <div className="actions">
          <button type="submit" disabled={!s || saving || !dirty}>
            <Icon icon={saving ? faSpinner : faFloppyDisk} spin={saving} /> {m.common.save}
          </button>
          {saved && !dirty && <span className="saved-note"><Icon icon={faCheck} /> {m.site.saved}</span>}
        </div>
      </form>

      <section className="csp-headers">
        <h2>{t.header}</h2>
        {s ? <pre className="csp-header"><code>{s.headers.map((h) => `${h.name}: ${h.value}`).join("\n")}</code></pre> : pending}
      </section>
    </>
  );
}
