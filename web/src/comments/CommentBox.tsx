import { useState } from "react";

/** The server's limit for a comment body (characters). */
export const MAX_BODY = 10000;

const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

interface Props {
  initial?: string;
  placeholder: string;
  submitLabel: string;
  autoFocus?: boolean;
  /** Rejecting shows the message under the box and keeps the text. */
  onSubmit: (body: string) => Promise<void>;
  onCancel?: () => void;
}

/** A plain-text box: ⌘Enter (Ctrl+Enter) or the button sends it. The text is cleared after a successful send. */
export function CommentBox({ initial = "", placeholder, submitLabel, autoFocus, onSubmit, onCancel }: Props) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const body = value.trim();
  const valid = body.length > 0 && body.length <= MAX_BODY;

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(body);
      setValue("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="comment-box">
      <textarea
        value={value}
        rows={3}
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-label={placeholder}
        disabled={busy}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void submit();
          } else if (e.key === "Escape" && onCancel) {
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      {body.length > MAX_BODY && <div className="error">Too long: {body.length} of {MAX_BODY} characters.</div>}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="comment-box-actions">
        <span className="muted">{MAC ? "⌘" : "Ctrl+"}Enter to send</span>
        <span className="grow" />
        {onCancel && (
          <button className="small" type="button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
        <button className="small primary" type="button" onClick={() => void submit()} disabled={!valid || busy}>
          {submitLabel}
        </button>
      </div>
    </div>
  );
}
