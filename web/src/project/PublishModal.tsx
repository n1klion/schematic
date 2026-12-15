import { useState } from "react";
import { Modal, useAction } from "../ui/Modal";

interface Props {
  onPublish: (message: string) => Promise<void>;
  onClose: () => void;
}

/** Asks for the revision message (1 to 500 characters). */
export function PublishModal({ onPublish, onClose }: Props) {
  const [message, setMessage] = useState("");
  const { busy, error, run } = useAction();
  const trimmed = message.trim();
  const invalid = trimmed === "" || trimmed.length > 500;
  return (
    <Modal
      title="Publish revision"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        if (invalid) return;
        void run(async () => {
          await onPublish(trimmed);
          onClose();
        });
      }}
    >
      <label>
        Message
        <textarea
          autoFocus
          rows={4}
          maxLength={500}
          value={message}
          placeholder="What changed?"
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
          }}
        />
      </label>
      <div className="muted">Publishes a snapshot of all files and their layouts.</div>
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
          Publish
        </button>
      </div>
    </Modal>
  );
}
