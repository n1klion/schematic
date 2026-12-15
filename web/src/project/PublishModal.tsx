import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ErrorText, Field, Modal, ModalActions, useAction } from "../ui/Modal";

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
      <Field label="Message">
        <Textarea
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
      </Field>
      <div className="text-sm text-muted-foreground">Publishes a snapshot of all files and their layouts.</div>
      {error && <ErrorText>{error}</ErrorText>}
      <ModalActions>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || invalid}>
          Publish
        </Button>
      </ModalActions>
    </Modal>
  );
}
