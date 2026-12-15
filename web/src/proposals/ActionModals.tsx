import { useState } from "react";
import { ApiError } from "../api/client";
import type { Proposal, ProposalConflict } from "../api/proposals";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ErrorText, Field, Modal, ModalActions, useAction } from "../ui/Modal";
import { conflictText } from "./format";

export type ApplyMode = "draft" | "publish";

interface ApplyProps {
  proposal: Proposal;
  mode: ApplyMode;
  onApply: (body: { mode: ApplyMode; message?: string; overwrite?: boolean }) => Promise<void>;
  onClose: () => void;
}

/**
 * Applies a proposal into the draft, or publishes it as a revision (the message starts as the title). When the draft
 * has changed the files after the base revision, the conflicts are listed and the button becomes "Overwrite and apply".
 */
export function ApplyModal({ proposal, mode, onApply, onClose }: ApplyProps) {
  const [message, setMessage] = useState(proposal.title.slice(0, 500));
  const [conflicts, setConflicts] = useState<ProposalConflict[]>(proposal.conflicts);
  const { busy, error, run } = useAction();
  const trimmed = message.trim();
  const invalid = mode === "publish" && (trimmed === "" || trimmed.length > 500);
  const overwrite = conflicts.length > 0;
  const submit = () =>
    run(async () => {
      try {
        await onApply({ mode, ...(mode === "publish" ? { message: trimmed } : {}), ...(overwrite ? { overwrite: true } : {}) });
        onClose();
      } catch (e) {
        // The draft moved on since the proposal was loaded: show what conflicts, and offer to overwrite.
        if (e instanceof ApiError && e.status === 409 && e.conflicts && e.conflicts.length > 0) {
          setConflicts(e.conflicts);
          return;
        }
        throw e;
      }
    });
  return (
    <Modal
      title={mode === "publish" ? "Apply and publish" : "Apply to draft"}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid) void submit();
      }}
    >
      <div className="text-sm text-muted-foreground">
        {mode === "publish"
          ? "Puts the proposed files into the draft and publishes the whole draft as a new revision."
          : "Puts the proposed files into the draft. Nothing is published."}
      </div>
      {conflicts.length > 0 && (
        <div className="flex flex-col gap-1 rounded-md border border-l-4 border-amber-700 bg-amber-500/10 px-2.5 py-2 text-sm dark:border-amber-400" role="alert">
          <strong>The draft changed these files after the proposal's base revision:</strong>
          <ul className="m-0 list-none p-0">
            {conflicts.map((c) => (
              <li key={c.path}>
                <span className="font-mono text-xs">{c.path}</span> <span className="text-muted-foreground">({conflictText(c.reason)})</span>
              </li>
            ))}
          </ul>
          <div>Applying overwrites them with the proposal's version.</div>
        </div>
      )}
      {mode === "publish" && (
        <Field label="Message">
          <Textarea
            autoFocus
            rows={3}
            maxLength={500}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
            }}
          />
        </Field>
      )}
      {error && <ErrorText>{error}</ErrorText>}
      <ModalActions>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant={overwrite ? "destructive" : "default"} disabled={busy || invalid}>
          {overwrite ? "Overwrite and apply" : mode === "publish" ? "Apply & publish" : "Apply to draft"}
        </Button>
      </ModalActions>
    </Modal>
  );
}

/** Asks for an optional reason (at most 1000 characters) and rejects the proposal. */
export function RejectModal({ onReject, onClose }: { onReject: (reason: string) => Promise<void>; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Modal
      title="Reject proposal"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await onReject(reason.trim());
          onClose();
        });
      }}
    >
      <Field label="Reason (optional)">
        <Textarea autoFocus rows={4} maxLength={1000} value={reason} placeholder="Tell the author why" onChange={(e) => setReason(e.target.value)} />
      </Field>
      {error && <ErrorText>{error}</ErrorText>}
      <ModalActions>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="destructive" disabled={busy}>
          Reject
        </Button>
      </ModalActions>
    </Modal>
  );
}
