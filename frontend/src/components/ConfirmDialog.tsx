"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";

export interface ConfirmOptions {
  message: string;
  /** What the action involves, under the message (a summary, a list). */
  details?: React.ReactNode;
  /** Label of the button that goes ahead; defaults to "OK" in the page's language. */
  confirmLabel?: string;
  /** A destructive action: the button turns red and Cancel gets the focus. */
  danger?: boolean;
  /** A second way to go ahead, beside the main one (`choose` resolves "alternative" for it). */
  alternativeLabel?: string;
}

export type Choice = "confirm" | "alternative" | null;
type Confirm = (options: ConfirmOptions) => Promise<boolean>;
type Choose = (options: ConfirmOptions & { alternativeLabel: string }) => Promise<Choice>;
const Ctx = createContext<{ confirm: Confirm; choose: Choose } | null>(null);

/** Asks before something irreversible, in a modal <dialog> styled like the site. */
export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const { m } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const okButton = useRef<HTMLButtonElement>(null);
  const [ask, setAsk] = useState<(ConfirmOptions & { resolve: (choice: Choice) => void }) | null>(null);

  const choose = useCallback<Choose>((options) => new Promise((resolve) => setAsk({ ...options, resolve })), []);
  const confirm = useCallback<Confirm>(
    (options) => new Promise((resolve) => setAsk({ ...options, alternativeLabel: undefined, resolve: (c) => resolve(c === "confirm") })),
    []);
  const value = useMemo(() => ({ confirm, choose }), [confirm, choose]);

  useEffect(() => {
    const d = dialog.current;
    if (!ask || !d) return;
    d.showModal();
    (ask.danger ? cancelButton : okButton).current?.focus();
  }, [ask]);

  const finish = (choice: Choice) => {
    if (!ask) return;
    ask.resolve(choice);
    setAsk(null);
    dialog.current?.close();
  };

  return (
    <Ctx.Provider value={value}>
      {children}
      <dialog
        ref={dialog}
        className="confirm-dialog"
        aria-labelledby="confirm-dialog-message"
        onCancel={(e) => { e.preventDefault(); finish(null); }}
        onClick={(e) => { if (e.target === dialog.current) finish(null); }}
      >
        {ask && (
          <form noValidate method="dialog" onSubmit={(e) => { e.preventDefault(); finish("confirm"); }}>
            <p id="confirm-dialog-message">{ask.message}</p>
            {ask.details && <div className="confirm-details">{ask.details}</div>}
            <div className="actions">
              <button ref={cancelButton} type="button" className="secondary" onClick={() => finish(null)}>{m.common.cancel}</button>
              {ask.alternativeLabel && (
                <button type="button" className="secondary" onClick={() => finish("alternative")}>{ask.alternativeLabel}</button>
              )}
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
  return v.confirm;
}

/** Two ways to go ahead: resolves "confirm", "alternative", or null when cancelled. */
export function useChoose(): Choose {
  const v = useContext(Ctx);
  if (!v) throw new Error("useChoose outside ConfirmProvider");
  return v.choose;
}
