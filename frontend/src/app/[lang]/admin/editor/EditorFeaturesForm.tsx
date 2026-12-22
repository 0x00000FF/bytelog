"use client";

import { Fragment, useEffect, useState } from "react";
import { Loading } from "@/components/Loading";
import { Icon, faCheck, faCircleExclamation, faFloppyDisk, faSpinner } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { BLOCK_FEATURES, EDITOR_CONTEXTS, INLINE_FEATURES, LAYOUT_FEATURES, type EditorContext } from "@/lib/editor-features";
import { editorFeaturesChanged } from "./actions";
import "@/styles/editor-features.css";

interface Policy {
  builtin: string[];
  plugins: { id: string; name: string; enabled: boolean }[];
  contexts: Record<EditorContext, string[]>;
  pluginContexts: Record<string, EditorContext[]>;
}

/**
 * What editors may make where: each built-in feature and each plugin, on or off for posts,
 * comments and the guestbook (GET/PUT /api/admin/editor/features). The API holds every saved
 * document to the same lists.
 */
export function EditorFeaturesForm() {
  const { m, errorText } = useI18n();
  const t = m.editorFeatures;
  const [p, setP] = useState<Policy | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => { api<Policy>("/api/admin/editor/features").then(setP, () => setLoadError(true)); }, []);

  if (loadError) return <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>;
  if (!p) return <Loading />;

  const has = (c: EditorContext, k: string) => p.contexts[c].includes(k);
  const toggle = (c: EditorContext, k: string, on: boolean) => {
    setSaved(false);
    setP({ ...p, contexts: { ...p.contexts, [c]: on ? [...p.contexts[c], k] : p.contexts[c].filter((x) => x !== k) } });
  };
  const pluginHas = (id: string, c: EditorContext) => (p.pluginContexts[id] ?? ["post"]).includes(c);
  const togglePlugin = (id: string, c: EditorContext, on: boolean) => {
    setSaved(false);
    const now = p.pluginContexts[id] ?? ["post"];
    setP({ ...p, pluginContexts: { ...p.pluginContexts, [id]: on ? [...now, c] : now.filter((x) => x !== c) } });
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const next = await api<Policy>("/api/admin/editor/features", { method: "PUT", json: { contexts: p!.contexts, pluginContexts: p!.pluginContexts } });
      setP(next);
      await editorFeaturesChanged();
      setSaved(true);
    } catch (err) {
      setError(errorText(err, m.common.saveFailed).join(" "));
    } finally {
      setBusy(false);
    }
  }

  const groups: [string, readonly string[]][] = [
    [t.groups.blocks, BLOCK_FEATURES.filter((k) => p.builtin.includes(k))],
    [t.groups.text, INLINE_FEATURES.filter((k) => p.builtin.includes(k))],
    [t.groups.layout, LAYOUT_FEATURES.filter((k) => p.builtin.includes(k))],
  ];
  const label = (k: string) => t.features[k as keyof typeof t.features] ?? k;

  return (
    <form method="post" noValidate className="editor-features" onSubmit={save}>
      <table className="admin-table feature-table">
        <thead>
          <tr>
            <th scope="col" />
            {EDITOR_CONTEXTS.map((c) => <th key={c} scope="col">{t.contexts[c]}</th>)}
          </tr>
        </thead>
        <tbody>
          <tr className="feature-fixed">
            <th scope="row">{t.paragraph}</th>
            {EDITOR_CONTEXTS.map((c) => <td key={c}><input type="checkbox" checked disabled aria-label={`${t.paragraph} · ${t.contexts[c]}`} /></td>)}
          </tr>
          {groups.map(([name, keys]) => (
            <Fragment key={name}>
              <tr className="feature-group"><th colSpan={4} scope="rowgroup">{name}</th></tr>
              {keys.map((k) => (
                <tr key={k}>
                  <th scope="row">{label(k)}</th>
                  {EDITOR_CONTEXTS.map((c) => (
                    <td key={c}>
                      <input type="checkbox" checked={has(c, k)} aria-label={`${label(k)} · ${t.contexts[c]}`}
                        onChange={(e) => toggle(c, k, e.target.checked)} />
                    </td>
                  ))}
                </tr>
              ))}
            </Fragment>
          ))}
          {p.plugins.length > 0 && (
            <>
              <tr className="feature-group"><th colSpan={4} scope="rowgroup">{t.groups.plugins}</th></tr>
              {p.plugins.map((x) => (
                <tr key={x.id} className={x.enabled ? undefined : "feature-off"}>
                  <th scope="row">{x.name}{!x.enabled && <span className="muted"> · {t.pluginOff}</span>}</th>
                  {EDITOR_CONTEXTS.map((c) => (
                    <td key={c}>
                      <input type="checkbox" checked={pluginHas(x.id, c)} aria-label={`${x.name} · ${t.contexts[c]}`}
                        onChange={(e) => togglePlugin(x.id, c, e.target.checked)} />
                    </td>
                  ))}
                </tr>
              ))}
            </>
          )}
        </tbody>
      </table>
      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="actions">
        <button type="submit" disabled={busy}><Icon icon={busy ? faSpinner : faFloppyDisk} spin={busy} /> {m.common.save}</button>
        {saved && <span className="saved-note"><Icon icon={faCheck} /> {t.saved}</span>}
      </div>
    </form>
  );
}
