import { expect, it, vi } from "vitest";
import { createLiveDecodeMeter, useLiveDecodeSpeed } from "@/modules/agents/live-decode-speed";

it("uses a one-second sample and drops to zero when the stream stalls", () => {
  vi.useFakeTimers();
  const meter = createLiveDecodeMeter("test-session");
  const rate = () => useLiveDecodeSpeed.getState()["test-session"];
  try {
    meter.sample("x".repeat(50));
    meter.sample("x".repeat(75));
    expect(rate()).toBeUndefined();
    vi.advanceTimersByTime(1000);
    expect(rate()).toBe(25);
    meter.sample("12345");
    vi.advanceTimersByTime(1000);
    expect(rate()).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(rate()).toBeUndefined();
    meter.sample("12345");
    meter.reset();
    vi.advanceTimersByTime(1000);
    expect(rate()).toBeUndefined();
  } finally {
    meter.reset();
    vi.useRealTimers();
  }
});
