import { useEffect, useRef, useSyncExternalStore } from "react";
import { type Events, realtime } from "./socket";

/** Runs `cb` for every message of this type while mounted (the latest `cb` is always used). */
export function useRealtime<K extends keyof Events>(type: K, cb: (e: Events[K]) => void) {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => realtime.on(type, (e) => ref.current(e)), [type]);
}

/** True while the shared socket is connected; anonymous visitors never are. */
export function useRealtimeConnected(): boolean {
  return useSyncExternalStore(
    (cb) => realtime.on("status", cb),
    () => realtime.connected,
  );
}

/** Keeps the shared socket open while `signedIn`. Used once, at the root. */
export function useRealtimeConnection(signedIn: boolean) {
  useEffect(() => {
    if (!signedIn) return;
    realtime.start();
    return () => realtime.stop();
  }, [signedIn]);
}
