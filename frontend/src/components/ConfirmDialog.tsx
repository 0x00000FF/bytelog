"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";

export interface ConfirmOptions {
  message: string;
  /** What the action involves, under the message (a summary, a list). */
  details?: React.ReactNode;
  /** Label of the button that goes ahead; defaults to "OK" in the page's language. */
  confirmLabel?: string;
  /** A destructive action: the button turns red and Cancel gets the focus. */
  danger?: boolean;
}

type Confirm = (options: ConfirmOptions) => Promise<boolean>;
const Ctx = createContext<Confirm | null>(null);

/** Asks before something irreversible, in a modal <dialog> styled like the site. */
export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const { m } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const okButton = useRef<HTMLButtonElement>(null);
  const [ask, setAsk] = useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);

  const confirm = useCallback<Confirm>((options) => new Promise((resolve) => setAsk({ ...options, resolve })), []);

  useEffect(() => {
    const d = dialog.current;
    if (!ask || !d) return;
    d.showModal();
    (ask.danger ? cancelButton : okButton).current?.focus();
  }, [ask]);

  const finish = (ok: boolean) => {
    if (!ask) return;
    ask.resolve(ok);
    setAsk(null);
    dialog.current?.close();
  };

  return (
    <Ctx.Provider value={confirm}>
      {children}
      <dialog
        ref={dialog}
        className="confirm-dialog"
        aria-labelledby="confirm-dialog-message"
        onCancel={(e) => { e.preventDefault(); finish(false); }}
        onClick={(e) => { if (e.target === dialog.current) finish(false); }}
      >
        {ask && (
          <form noValidate method="dialog" onSubmit={(e) => { e.preventDefault(); finish(true); }}>
            <p id="confirm-dialog-message">{ask.message}</p>
            {ask.details && <div className="confirm-details">{ask.details}</div>}
            <div className="actions">
              <button ref={cancelButton} type="button" className="secondary" onClick={() => finish(false)}>{m.common.cancel}</button>
              <button ref={okButton} type="submit" className={ask.danger ? "danger" : undefined}>
                {ask.confirmLabel ?? m.common.ok}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </Ctx.Provider>
  );
}

/** `if (!(await confirm({ message, danger: true, confirmLabel: m.common.delete }))) return;` */
export function useConfirm(): Confirm {
  const v = useContext(Ctx);
  if (!v) throw new Error("useConfirm outside ConfirmProvider");
  return v;
}
