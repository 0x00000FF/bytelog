"use client";
/* eslint-disable @next/next/no-img-element -- icon files from the API and object URLs of the chosen picture */

import { useEffect, useRef, useState } from "react";
import { useConfirm } from "@/components/ConfirmDialog";
import { Icon, faCheck, faCircleExclamation, faFloppyDisk, faImage, faRotateLeft, faSpinner, faXmark } from "@/components/icons";
import { useI18n } from "@/i18n/client";
import { api } from "@/lib/api-client";
import { siteSettingsSaved } from "./actions";
import "@/styles/site-icon.css";

/** Limits the API applies too (Settings/SiteIconImages.cs); checked here first to answer at once. */
const TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_BYTES = 5 * 1024 * 1024;
const MIN_SIDE = 48;
const MAX_SIDE = 8192;
const MAX_PIXELS = 40_000_000;

/** Kept in step with lib/site.ts (a server-only module). */
const iconUrl = (name: string, version: string | null) => `/api/site/icon/${name}${version ? `?v=${encodeURIComponent(version)}` : ""}`;

interface Pending { file: File; url: string }

/**
 * The site icon: how it looks now (or how the chosen picture will look, cropped to its centred
 * square), a picture to upload by button or drop, saving it, and going back to the built-in icon.
 * Buttons only: it sits inside the site settings form, whose submit saves the other settings.
 */
export function SiteIconSection({ siteName }: { siteName: string }) {
  const { m, error: codeText, errorText } = useI18n();
  const t = m.site.icon;
  const confirm = useConfirm();
  const input = useRef<HTMLInputElement>(null);
  const [version, setVersion] = useState<string | null | undefined>(undefined);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState<"save" | "reset" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    api<{ iconVersion?: string | null }>("/api/site").then((s) => setVersion(s.iconVersion ?? null), () => setVersion(null));
  }, []);

  useEffect(() => () => { if (pending) URL.revokeObjectURL(pending.url); }, [pending]);

  async function choose(file: File | undefined) {
    if (!file) return;
    setSaved(false);
    setError(null);
    if (!TYPES.includes(file.type)) return setError(codeText("icon.invalid"));
    if (file.size > MAX_BYTES) return setError(codeText(`icon.file_too_large|${MAX_BYTES / (1024 * 1024)}`));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
    } catch {
      URL.revokeObjectURL(url);
      return setError(codeText("icon.invalid"));
    }
    const { naturalWidth: w, naturalHeight: h } = img;
    if (w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_PIXELS) {
      URL.revokeObjectURL(url);
      return setError(codeText(`icon.too_large|${MAX_SIDE}|${MAX_PIXELS / 1_000_000}`));
    }
    if (Math.min(w, h) < MIN_SIDE) {
      URL.revokeObjectURL(url);
      return setError(codeText(`icon.too_small|${MIN_SIDE}`));
    }
    setPending({ file, url });
  }

  async function save() {
    if (!pending) return;
    setBusy("save");
    setError(null);
    try {
      const form = new FormData();
      form.append("file", pending.file, pending.file.name);
      const res = await api<{ iconVersion: string | null }>("/api/admin/settings/site/icon", { method: "PUT", body: form });
      setVersion(res.iconVersion);
      setPending(null);
      await siteSettingsSaved();
      setSaved(true);
    } catch (err) {
      setError(errorText(err, m.common.saveFailed).join(" "));
    } finally {
      setBusy(null);
    }
  }

  async function reset() {
    if (!(await confirm({ message: t.confirmReset, confirmLabel: t.reset, danger: true }))) return;
    setBusy("reset");
    setError(null);
    setSaved(false);
    try {
      await api("/api/admin/settings/site/icon", { method: "DELETE" });
      setVersion(null);
      await siteSettingsSaved();
    } catch (err) {
      setError(errorText(err, m.common.saveFailed).join(" "));
    } finally {
      setBusy(null);
    }
  }

  const cancel = () => {
    setPending(null);
    setError(null);
  };

  const loaded = version !== undefined;
  // A chosen picture is shown as the browser crops it (object-fit: cover, centred), like the server will.
  const src = (name: string) => pending?.url ?? (loaded ? iconUrl(name, version) : undefined);
  const small = src("icon-32.png");
  const large = src("apple-touch-icon.png");

  return (
    <section>
      <h2>{t.title}</h2>
      <div
        className={`setting-rows site-icon${dragging ? " dragging" : ""}`}
        data-testid="site-icon"
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
        onDrop={(e) => { e.preventDefault(); setDragging(false); void choose(e.dataTransfer.files[0]); }}
      >
        <div className="site-icon-previews">
          <figure className="icon-large">
            {large && <img src={large} alt="" width={180} height={180} data-testid="icon-preview-180" />}
            <figcaption>180 px</figcaption>
          </figure>
          <figure className="icon-small">
            {small && <img src={small} alt="" width={32} height={32} data-testid="icon-preview-32" />}
            <figcaption>32 px</figcaption>
          </figure>
          <div className="icon-tabs">
            {(["light", "dark"] as const).map((theme) => (
              <figure key={theme} className={`icon-tab ${theme}`}>
                <div className="tab-strip">
                  <span className="tab">
                    {small && <img src={small} alt="" width={16} height={16} />}
                    <span className="tab-title">{siteName}</span>
                    <Icon icon={faXmark} className="tab-close" />
                  </span>
                </div>
                <figcaption>{theme === "light" ? t.tabLight : t.tabDark}</figcaption>
              </figure>
            ))}
          </div>
        </div>
        <div className="site-icon-actions">
          <input
            ref={input}
            type="file"
            accept={TYPES.join(",")}
            hidden
            data-testid="icon-file"
            onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }}
          />
          {pending ? (
            <>
              <span className="icon-state pending">{t.pending}</span>
              <button type="button" onClick={save} disabled={busy !== null}>
                <Icon icon={busy === "save" ? faSpinner : faFloppyDisk} spin={busy === "save"} /> {t.save}
              </button>
              <button type="button" className="secondary" onClick={cancel} disabled={busy !== null}>{t.cancel}</button>
            </>
          ) : (
            <>
              {loaded && version === null && <span className="icon-state">{t.isDefault}</span>}
              <button type="button" className="secondary" onClick={() => input.current?.click()} disabled={!loaded || busy !== null}>
                <Icon icon={faImage} /> {t.upload}
              </button>
              {version && (
                <button type="button" className="secondary" onClick={reset} disabled={busy !== null}>
                  <Icon icon={busy === "reset" ? faSpinner : faRotateLeft} spin={busy === "reset"} /> {t.reset}
                </button>
              )}
              {saved && <span className="saved-note"><Icon icon={faCheck} /> {t.saved}</span>}
            </>
          )}
        </div>
        {error && <p className="error"><Icon icon={faCircleExclamation} /> {error}</p>}
      </div>
    </section>
  );
}
