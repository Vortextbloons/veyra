import { create } from "zustand";

// Transient readings stay separate from session updates and persistence.
export const useLiveDecodeSpeed = create<Record<string, number>>(() => ({}));

const SAMPLE_WINDOW_MS = 1000;
const BYTES_PER_TOKEN = 5;
const encoder = new TextEncoder();

export function createLiveDecodeMeter(sessionId: string) {
  let bytes = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  function reset() {
    clearInterval(timer);
    timer = undefined;
    bytes = 0;
    if (useLiveDecodeSpeed.getState()[sessionId] === undefined) return;
    useLiveDecodeSpeed.setState((state) => {
      const remaining = { ...state };
      delete remaining[sessionId];
      return remaining;
    }, true);
  }

  return {
    sample(text: string) {
      bytes += encoder.encode(text).length;
      timer ??= setInterval(() => {
        if (bytes === 0) {
          reset();
          return;
        }
        const rate = bytes / BYTES_PER_TOKEN / (SAMPLE_WINDOW_MS / 1000);
        bytes = 0;
        useLiveDecodeSpeed.setState({ [sessionId]: rate });
      }, SAMPLE_WINDOW_MS);
    },
    reset,
  };
}
