import type { Count } from "../api/comments";
import type { Schema } from "../model";

/** What the host can do with the editor (see SchemaEditor). */
export interface EditorHandle {
  getText(): string;
  /** The text to parse. Remember the document at this moment, so `setParsed` can place the results correctly even if
   * the user typed in the meantime. */
  snapshot(): string;
  /** Hands over the model parsed from `text` (a result of `snapshot()` or the initial text): table anchors,
   * diagnostics and completion data. */
  setParsed(schema: Schema, text: string): void;
  /** Replaces the document as one undoable change (import, format). Only the changed middle is replaced. */
  replaceAll(text: string): void;
  /** Scrolls to a table's definition and highlights its name; does not move the cursor or take focus. */
  reveal(table: number): void;
  /** Sets the open-thread counts of the file: lines of commented tables and columns get a gutter marker. */
  setComments(counts: Count[]): void;
  gotoDiagnostic(index: number): void;
  hasFocus(): boolean;
  focus(): void;
  toast(message: string): void;
}
