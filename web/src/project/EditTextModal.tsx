import { useRef, useState } from "react";
import type { Diagnostic } from "../model";
import { DiagnosticList } from "../ui/DiagnosticList";
import { Modal, useAction } from "../ui/Modal";

interface Props {
  /** The current text of the file. */
  initial: string;
  /** Saves the text; resolves to the diagnostics the server found. */
  onSave: (text: string) => Promise<Diagnostic[]>;
  onClose: () => void;
}

// A minimal text editor: a plain textarea. Issue #27 replaces it with the real editor.
// The textarea is uncontrolled on purpose: files can be megabytes, so no state follows each keystroke.
export function EditTextModal({ initial, onSave, onClose }: Props) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [diagnostics, setDiagnostics] = useState<Diagnostic[] | null>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, setError, run } = useAction();
  const errors = diagnostics?.filter((d) => d.severity === "error") ?? [];

  const save = () =>
    run(async () => {
      const ds = await onSave(area.current!.value);
      const hasErrors = ds.some((d) => d.severity === "error");
      setDiagnostics(ds);
      setSaved(true);
      if (!hasErrors) onClose();
    });

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      area.current!.value = await file.text();
      setSaved(false);
    } catch {
      setError("Cannot read the file");
    }
  };

  return (
    <Modal
      title="Edit text"
      size="full"
      persistent
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <textarea ref={area} className="editor mono" defaultValue={initial} spellCheck={false} autoFocus onChange={() => setSaved(false)} />
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {saved && diagnostics && errors.length > 0 && (
        <div className="diag-result">
          <div className="error">Saved with {errors.length} {errors.length === 1 ? "error" : "errors"}:</div>
          <DiagnosticList items={diagnostics} />
        </div>
      )}
      <div className="modal-actions">
        <label className="file-input">
          Import .schm…
          <input type="file" accept=".schm,text/plain" hidden onChange={(e) => void importFile(e.target.files?.[0])} />
        </label>
        <span className="grow" />
        <button type="button" onClick={onClose}>
          {saved ? "Close" : "Cancel"}
        </button>
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    </Modal>
  );
}
