"use client";

import { useEffect, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { Loading } from "@/components/Loading";
import { Icon, faCheck, faCircleExclamation, faFloppyDisk, faKey, faPlug, faSpinner, faTrash } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import "@/styles/translate.css";

interface YouTubeSettings { apiKeySet: boolean }

const ENDPOINT = "/api/admin/settings/youtube";

/** Keys of outside services the site calls. A saved key is never sent back: only whether one is set. */
export function IntegrationsForm() {
  const { m, errorText } = useI18n();
  const t = m.integrations.youtube;
  const confirm = useConfirm();
  const [s, setS] = useState<YouTubeSettings | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState<"save" | "remove" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api<YouTubeSettings>(ENDPOINT).then(setS, () => setLoadError(true));
  }, []);

  async function save(key: string, kind: "save" | "remove") {
    setBusy(kind);
    setError(null);
    setNote(null);
    try {
      const next = kind === "remove" ? await api<YouTubeSettings>(ENDPOINT, { method: "DELETE" })
        : await api<YouTubeSettings>(ENDPOINT, { method: "PUT", json: { apiKey: key } });
      setS(next);
      setApiKey("");
      if (kind === "save") setNote({ ok: true, text: t.saved });
    } catch (err) {
      setError(errorText(err, m.common.saveFailed)[0]);
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    setBusy("test");
    setError(null);
    setNote(null);
    try {
      await api(`${ENDPOINT}/test`, { method: "POST", json: { apiKey: apiKey.trim() || null } });
      setNote({ ok: true, text: t.testOk });
    } catch (err) {
      setNote({ ok: false, text: errorText(err, m.common.requestFailed)[0] });
    } finally {
      setBusy(null);
    }
  }

  const keySet = !!s?.apiKeySet;
  return (
    <form method="post" noValidate className="settings-list site-settings llm-settings integrations-settings"
      onSubmit={(e) => { e.preventDefault(); if (apiKey.trim()) void save(apiKey.trim(), "save"); }}>
      {loadError && <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>}
      <section>
        <h2>{t.youtube}</h2>
        {s ? (
          <ul className="setting-rows">
            <li>
              <div className="setting-field">
                <span>{t.apiKey}</span>
                <span className={`key-state${keySet ? " set" : ""}`}>
                  <Icon icon={keySet ? faCheck : faKey} /> {keySet ? t.keySet : t.keyNotSet}
                </span>
              </div>
            </li>
            <li>
              <label className="setting-field">
                <span>{t.newKey}</span>
                <span className="key-field">
                  <input name="youtubeApiKey" type="password" value={apiKey} onChange={(e) => { setApiKey(e.target.value); setNote(null); }}
                    placeholder={keySet ? "••••••••" : ""} autoComplete="new-password" spellCheck={false} maxLength={200} />
                  {keySet && (
                    <button type="button" className="secondary" disabled={!!busy}
                      onClick={async () => {
                        if (await confirm({ message: t.confirmRemoveKey, confirmLabel: m.common.delete, danger: true })) void save("", "remove");
                      }}>
                      <Icon icon={busy === "remove" ? faSpinner : faTrash} spin={busy === "remove"} /> {t.removeKey}
                    </button>
                  )}
                </span>
              </label>
            </li>
          </ul>
        ) : !loadError && <Loading />}
      </section>

      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="actions">
        <button type="submit" disabled={!s || !!busy || !apiKey.trim()}>
          <Icon icon={busy === "save" ? faSpinner : faFloppyDisk} spin={busy === "save"} /> {m.common.save}
        </button>
        <button type="button" className="secondary test-button" disabled={!s || !!busy || (!keySet && !apiKey.trim())} onClick={() => void test()}>
          <Icon icon={busy === "test" ? faSpinner : faPlug} spin={busy === "test"} /> {busy === "test" ? t.testing : t.test}
        </button>
        {note && (
          <p className={`test-result ${note.ok ? "ok" : "fail"}`} role="status">
            <Icon icon={note.ok ? faCheck : faCircleExclamation} /> {note.text}
          </p>
        )}
      </div>
    </form>
  );
}
