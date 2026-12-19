"use client";

import { useEffect, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { Loading } from "@/components/Loading";
import { Select } from "@/components/Select";
import {
  Icon, faCheck, faCircleExclamation, faFloppyDisk, faKey, faListUl, faPlug, faSpinner, faTrash,
} from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import "@/styles/translate.css";

const PROVIDERS = ["anthropic", "openai", "gemini", "deepseek", "glm", "openai_compatible", "agent"] as const;
type Provider = (typeof PROVIDERS)[number];
const REGIONS = ["global", "china"] as const;
type Region = (typeof REGIONS)[number];
const ANTHROPIC_DEFAULT = "claude-opus-5-5";

interface LlmSettings {
  enabled: boolean;
  provider: Provider;
  model: string;
  baseUrl: string | null;
  region: Region;
  providers: Record<Provider, { apiKeySet: boolean; model: string | null }>;
  agent: string | null;
  agents: AgentInfo[];
  configured: boolean;
}

interface AgentInfo { id: string; kind: "claude" | "codex"; available: boolean }

interface ModelInfo { id: string; name: string | null }

const ENDPOINT = "/api/admin/settings/llm";

/** The provider and model that translate posts, and the providers' keys (never sent back: only whether each is set). */
export function LlmSettingsForm() {
  const { m, errorText, fmt } = useI18n();
  const t = m.translate.settings;
  const confirm = useConfirm();
  const [s, setS] = useState<LlmSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [provider, setProvider] = useState<Provider>("anthropic");
  const [model, setModel] = useState(ANTHROPIC_DEFAULT);
  const [baseUrl, setBaseUrl] = useState("");
  const [region, setRegion] = useState<Region>("global");
  const [apiKey, setApiKey] = useState("");
  const [agent, setAgent] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "remove" | "test" | "models" | null>(null);
  const [saved, setSaved] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  /** The last model list, for the provider/address/region it was loaded for. */
  const [list, setList] = useState<{ for: string; models: ModelInfo[] } | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const apply = (x: LlmSettings) => {
    setS(x);
    setEnabled(x.enabled);
    setProvider(x.provider);
    setModel(x.model);
    setBaseUrl(x.baseUrl ?? "");
    setRegion(x.region);
    setApiKey("");
    setAgent(x.agent ?? x.agents.find((a) => a.available)?.id ?? null);
  };

  useEffect(() => {
    api<LlmSettings>(ENDPOINT).then(apply, () => setLoadError(true));
  }, []);

  const listFor = `${provider}|${provider === "openai_compatible" ? baseUrl.trim() : ""}|${provider === "glm" ? region : ""}`;
  const models = list?.for === listFor ? list.models : null;
  const keySet = !!s?.providers[provider]?.apiKeySet;
  const dirty = !!s && (enabled !== s.enabled || provider !== s.provider || model.trim() !== s.model || apiKey.trim() !== ""
    || (provider === "openai_compatible" && baseUrl.trim() !== (s.baseUrl ?? ""))
    || (provider === "glm" && region !== s.region)
    || (provider === "agent" && agent !== s.agent));
  const isAgent = provider === "agent";
  const canTest = !!s && (s.provider === "agent"
    ? s.agents.some((a) => a.id === s.agent && a.available)
    : s.providers[s.provider].apiKeySet || s.provider === "openai_compatible");
  const touched = () => { setSaved(false); setTest(null); setError(null); };

  function chooseProvider(p: Provider) {
    if (!s || p === provider) return;
    setProvider(p);
    setModel(p === s.provider ? s.model : s.providers[p].model ?? (p === "anthropic" ? ANTHROPIC_DEFAULT : ""));
    setApiKey("");
    setListError(null);
    touched();
  }

  async function put(key: string | null, kind: "save" | "remove") {
    setBusy(kind);
    setError(null);
    setTest(null);
    try {
      apply(await api<LlmSettings>(ENDPOINT, {
        method: "PUT",
        json: {
          enabled, provider, model: model.trim(), apiKey: key,
          baseUrl: provider === "openai_compatible" ? baseUrl.trim() : null,
          region: provider === "glm" ? region : null,
          agent: isAgent ? agent : null,
        },
      }));
      setSaved(true);
    } catch (err) {
      setError(errorText(err, m.common.saveFailed).join(" "));
    } finally {
      setBusy(null);
    }
  }

  async function loadModels() {
    setBusy("models");
    setListError(null);
    try {
      const r = await api<{ models: ModelInfo[] }>(`${ENDPOINT}/models`, {
        method: "POST",
        json: {
          provider, apiKey: apiKey.trim() || null,
          baseUrl: provider === "openai_compatible" ? baseUrl.trim() : null,
          region: provider === "glm" ? region : null,
        },
      });
      setList({ for: listFor, models: r.models });
      if (r.models.length === 0) setListError(t.noModels);
    } catch (err) {
      setList(null);
      setListError(errorText(err, m.common.loadFailed).join(" "));
    } finally {
      setBusy(null);
    }
  }

  async function runTest() {
    setBusy("test");
    setTest(null);
    try {
      await api(`${ENDPOINT}/test`, { method: "POST" });
      setTest({ ok: true, text: t.testOk });
    } catch (err) {
      setTest({ ok: false, text: errorText(err, t.testFailed).join(" ") });
    } finally {
      setBusy(null);
    }
  }

  const pending = !s && !loadError && <Loading />;
  const inList = !!models?.some((x) => x.id === model.trim());

  return (
    <form method="post" noValidate className="settings-list site-settings llm-settings"
      onSubmit={(e) => { e.preventDefault(); void put(apiKey.trim() || null, "save"); }}>
      {loadError && <p className="error"><Icon icon={faCircleExclamation} /> {m.common.loadFailed}</p>}
      <section>
        <h2>{t.translation}</h2>
        {s ? (
          <ul className="setting-rows">
            <li>
              <label className="check">
                <input type="checkbox" name="enabled" checked={enabled} onChange={(e) => { setEnabled(e.target.checked); touched(); }} /> {t.enabled}
              </label>
            </li>
          </ul>
        ) : pending}
      </section>

      <section>
        <h2>{t.provider}</h2>
        {s ? (
          <ul className="setting-rows">
            <li>
              <Select<Provider>
                className="provider-select"
                label={t.provider}
                value={provider}
                onChange={chooseProvider}
                options={PROVIDERS.map((p) => ({
                  value: p,
                  text: t.providers[p],
                  label: (
                    <span className="provider-option" data-provider={p}>
                      {t.providers[p]}
                      {s.providers[p].apiKeySet && <Icon icon={faKey} className="provider-key" title={t.keySet} />}
                    </span>
                  ),
                }))}
              />
            </li>
            {isAgent && (
              <li>
                <div className="setting-field">
                  <span>{t.agent}</span>
                  {s.agents.length > 0 ? (
                    <Select<string>
                      className="agent-select"
                      label={t.agent}
                      value={agent ?? ""}
                      onChange={(id) => { setAgent(id); touched(); }}
                      options={[
                        ...(agent ? [] : [{ value: "", label: <span className="muted">{t.agent}</span>, disabled: true }]),
                        ...s.agents.map((a) => ({
                          value: a.id,
                          disabled: !a.available,
                          text: t.agentKinds[a.kind],
                          label: (
                            <span className="agent-option" data-agent={a.id}>
                              {t.agentKinds[a.kind]} <code>{a.id}</code>
                              {!a.available && <span className="agent-missing">{t.agentMissing}</span>}
                            </span>
                          ),
                        })),
                      ]}
                    />
                  ) : <span className="no-agents">{t.noAgents}</span>}
                </div>
              </li>
            )}
            {provider === "openai_compatible" && (
              <li>
                <label className="setting-field">
                  <span>{t.baseUrl}</span>
                  <input name="baseUrl" type="url" inputMode="url" value={baseUrl} spellCheck={false} autoComplete="off"
                    placeholder="http://localhost:11434/v1" onChange={(e) => { setBaseUrl(e.target.value); touched(); }} />
                </label>
              </li>
            )}
            {provider === "glm" && (
              <li>
                <div className="setting-field">
                  <span>{t.region}</span>
                  <Select<Region>
                    className="region-select"
                    label={t.region}
                    value={region}
                    onChange={(x) => { setRegion(x); touched(); }}
                    options={REGIONS.map((x) => ({ value: x, label: t.regions[x] }))}
                  />
                </div>
              </li>
            )}
            {!isAgent && <>
            <li>
              <div className="setting-field">
                <span>{provider === "openai_compatible" ? t.apiKeyOptional : t.apiKey}</span>
                <span className={`key-state${keySet ? " set" : ""}`}>
                  <Icon icon={keySet ? faCheck : faKey} /> {keySet ? t.keySet : t.keyNotSet}
                </span>
              </div>
            </li>
            <li>
              <label className="setting-field">
                <span>{t.newKey}</span>
                <span className="key-field">
                  <input name="apiKey" type="password" value={apiKey} onChange={(e) => { setApiKey(e.target.value); touched(); }}
                    placeholder={keySet ? "••••••••" : ""} autoComplete="new-password" spellCheck={false} />
                  {keySet && (
                    <button type="button" className="secondary" disabled={!!busy}
                      onClick={async () => {
                        if (await confirm({ message: fmt(t.confirmRemoveKey, { provider: t.providers[provider] }), confirmLabel: m.common.delete, danger: true }))
                          void put("", "remove");
                      }}>
                      <Icon icon={busy === "remove" ? faSpinner : faTrash} spin={busy === "remove"} /> {t.removeKey}
                    </button>
                  )}
                </span>
              </label>
            </li>
            </>}
          </ul>
        ) : pending}
      </section>

      <section>
        <h2>{t.model}</h2>
        {s ? (
          <ul className="setting-rows">
            <li>
              <div className="setting-field">
                <span>{t.currentModel}</span>
                <span className="current-model">
                  {t.providers[s.provider]}
                  {s.provider === "agent" && s.agent && <> · <code>{s.agent}</code></>}
                  {s.model && <> · <code>{s.model}</code></>}
                </span>
              </div>
            </li>
            <li>
              <label className="setting-field">
                <span>{isAgent ? t.modelIdOptional : t.modelId}</span>
                <input name="model" className="model-input" value={model} spellCheck={false} autoComplete="off"
                  onChange={(e) => { setModel(e.target.value); touched(); }} />
              </label>
            </li>
            {!isAgent && (
            <li>
              <div className="setting-field">
                <span>{t.modelList}</span>
                <span className="model-list">
                  {models && models.length > 0 && (
                    <Select<string>
                      className="model-select"
                      label={t.modelList}
                      value={inList ? model.trim() : ""}
                      onChange={(x) => { if (x) { setModel(x); touched(); } }}
                      options={[
                        { value: "", label: t.pickModel },
                        ...models.map((x) => ({ value: x.id, label: x.name && x.name !== x.id ? `${x.name} (${x.id})` : x.id, text: x.name ?? x.id })),
                      ]}
                    />
                  )}
                  <button type="button" className="secondary load-models" disabled={!!busy} onClick={() => void loadModels()}>
                    <Icon icon={busy === "models" ? faSpinner : faListUl} spin={busy === "models"} /> {busy === "models" ? t.loadingModels : t.loadModels}
                  </button>
                  {listError && <span className="list-error"><Icon icon={faCircleExclamation} /> {listError}</span>}
                </span>
              </div>
            </li>
            )}
          </ul>
        ) : pending}
      </section>

      {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      <div className="actions">
        <button type="submit" disabled={!s || !!busy}>
          <Icon icon={busy === "save" ? faSpinner : faFloppyDisk} spin={busy === "save"} /> {m.common.save}
        </button>
        <button type="button" className="secondary test-button" disabled={!canTest || dirty || !!busy} onClick={() => void runTest()}>
          <Icon icon={busy === "test" ? faSpinner : faPlug} spin={busy === "test"} /> {busy === "test" ? t.testing : t.test}
        </button>
        {saved && !dirty && <span className="saved-note"><Icon icon={faCheck} /> {t.saved}</span>}
        {test && (
          <p className={`test-result ${test.ok ? "ok" : "fail"}`} role="status">
            <Icon icon={test.ok ? faCheck : faCircleExclamation} /> {test.text}
          </p>
        )}
      </div>
    </form>
  );
}
