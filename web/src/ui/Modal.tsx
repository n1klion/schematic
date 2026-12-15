import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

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

const SIZES = {
  normal: "sm:max-w-md",
  wide: "sm:max-w-3xl",
  full: "h-[calc(100vh-4rem)] sm:max-w-[min(1200px,calc(100vw-4rem))]",
} as const;

/** A dialog over a backdrop; Escape and a click on the backdrop close it. */
export function Modal({ title, onClose, onSubmit, size = "normal", persistent, children }: ModalProps) {
  const bodyClass = "flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-0.5";
  return (
    <Dialog open onOpenChange={(open) => !open && !persistent && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        aria-label={title}
        className={cn("flex max-h-[calc(100vh-4rem)] flex-col gap-4 overflow-hidden", SIZES[size])}
        onInteractOutside={(e) => persistent && e.preventDefault()}
        onEscapeKeyDown={(e) => persistent && e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {onSubmit ? (
          <form className={bodyClass} onSubmit={onSubmit}>
            {children}
          </form>
        ) : (
          <div className={bodyClass}>{children}</div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The button row at the bottom of a dialog. */
export function ModalActions({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mt-1 flex justify-end gap-2", className)}>{children}</div>;
}

/** A labelled form field. */
export function Field({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cn("flex flex-col gap-1.5 text-sm font-medium", className)}>
      {label}
      {children}
    </label>
  );
}

/** An inline error line. */
export function ErrorText({ children }: { children: ReactNode }) {
  return (
    <div className="text-sm text-destructive" role="alert">
      {children}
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
      <p className="text-sm text-muted-foreground">{message}</p>
      {error && <ErrorText>{error}</ErrorText>}
      <ModalActions>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="destructive" disabled={busy} autoFocus>
          {confirmLabel}
        </Button>
      </ModalActions>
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
      <Field label={label}>
        <Input type="text" autoFocus value={value} onChange={(e) => setValue(e.target.value)} onFocus={(e) => e.target.select()} />
      </Field>
      {(problem ?? hint) && <div className={cn("text-sm", problem ? "text-destructive" : "text-muted-foreground")}>{problem ?? hint}</div>}
      {error && <ErrorText>{error}</ErrorText>}
      <ModalActions>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || invalid}>
          {confirmLabel}
        </Button>
      </ModalActions>
    </Modal>
  );
}
