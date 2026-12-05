import { create } from "zustand";

// Transient readings stay separate from session updates and persistence.
export const useLiveDecodeSpeed = create<Record<string, number>>(() => ({}));

const UPDATE_INTERVAL_MS = 250;
const BYTES_PER_TOKEN = 5;
const encoder = new TextEncoder();

export function createLiveDecodeMeter(sessionId: string) {
  let bytes = 0;
  let lastUpdateAt = 0;

  return {
    sample(text: string, firstTokenAt: number, now: number) {
      bytes += encoder.encode(text).length;
      const elapsed = now - firstTokenAt;
      if (elapsed < UPDATE_INTERVAL_MS || now - lastUpdateAt < UPDATE_INTERVAL_MS) return;
      lastUpdateAt = now;
      const rate = bytes / BYTES_PER_TOKEN / (elapsed / 1000);
      useLiveDecodeSpeed.setState({ [sessionId]: rate });
    },
    reset() {
      bytes = 0;
      lastUpdateAt = 0;
      if (useLiveDecodeSpeed.getState()[sessionId] === undefined) return;
      useLiveDecodeSpeed.setState((state) => {
        const remaining = { ...state };
        delete remaining[sessionId];
        return remaining;
      }, true);
    },
  };
}
