import { useEffect, useState } from "react";
import type { FormEvent, ReactNode } from "react";

interface ModalProps {
  title: string;
  onClose: () => void;
  /** Makes the dialog a `<form>`. */
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  /** `wide`: for tables and lists; `full`: nearly the whole window (the text editor). */
  size?: "normal" | "wide" | "full";
  /** Only the buttons close it (not Escape or a click outside): for dialogs that hold unsaved work. */
  persistent?: boolean;
  children: ReactNode;
}

/** A dialog over a backdrop; Escape and a click on the backdrop close it. */
export function Modal({ title, onClose, onSubmit, size = "normal", persistent, children }: ModalProps) {
  useEffect(() => {
    if (persistent) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, persistent]);
  const props = {
    className: `modal ${size}`,
    role: "dialog",
    "aria-modal": true,
    "aria-label": title,
  } as const;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => !persistent && e.target === e.currentTarget && onClose()}>
      {onSubmit ? (
        <form {...props} onSubmit={onSubmit}>
          <h2>{title}</h2>
          {children}
        </form>
      ) : (
        <div {...props}>
          <h2>{title}</h2>
          {children}
        </div>
      )}
    </div>
  );
}

/** Runs an async action with a busy flag and an inline error. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

interface ConfirmProps {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

/** An in-app confirmation (never `window.confirm`). */
export function ConfirmModal({ title, message, confirmLabel, onConfirm, onClose }: ConfirmProps) {
  const { busy, error, run } = useAction();
  return (
    <Modal
      title={title}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await onConfirm();
          onClose();
        });
      }}
    >
      <p className="modal-text">{message}</p>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="primary danger" disabled={busy} autoFocus>
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

interface TextPromptProps {
  title: string;
  label: string;
  initial?: string;
  confirmLabel: string;
  /** An error message for an invalid value, or null. Shown as a hint while typing. */
  validate?: (value: string) => string | null;
  hint?: string;
  onSubmit: (value: string) => Promise<void>;
  onClose: () => void;
}

/** A one-field prompt (never `window.prompt`). */
export function TextPromptModal({ title, label, initial = "", confirmLabel, validate, hint, onSubmit, onClose }: TextPromptProps) {
  const [value, setValue] = useState(initial);
  const { busy, error, run } = useAction();
  const problem = value === initial || value === "" ? null : (validate?.(value) ?? null);
  const invalid = value.trim() === "" || value === initial || (validate?.(value) ?? null) !== null;
  return (
    <Modal
      title={title}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        if (invalid) return;
        void run(async () => {
          await onSubmit(value);
          onClose();
        });
      }}
    >
      <label>
        {label}
        <input type="text" autoFocus value={value} onChange={(e) => setValue(e.target.value)} onFocus={(e) => e.target.select()} />
      </label>
      {(problem ?? hint) && <div className={problem ? "error" : "muted"}>{problem ?? hint}</div>}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={busy || invalid}>
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
