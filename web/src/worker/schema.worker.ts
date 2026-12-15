// The schema worker: owns the WebAssembly core, so parsing and layout never block the UI thread.

import init from "../wasm/pkg/schematic_wasm.js";
import { createHandlers } from "./handlers";
import type { ReplyMessage, RequestMessage } from "./protocol";

const ready = init();
const handlers = createHandlers();

self.onmessage = async (e: MessageEvent<RequestMessage>) => {
  const { id, op, args } = e.data;
  let reply: ReplyMessage;
  try {
    await ready;
    const handler = handlers[op] as (a: typeof args) => unknown;
    reply = { id, ok: true, result: handler(args) };
  } catch (err) {
    reply = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const transfer: Transferable[] = [];
  if (reply.ok && reply.result && typeof reply.result === "object") {
    for (const v of Object.values(reply.result)) {
      if (ArrayBuffer.isView(v)) transfer.push(v.buffer as ArrayBuffer);
    }
  }
  (self as unknown as Worker).postMessage(reply, transfer);
};
