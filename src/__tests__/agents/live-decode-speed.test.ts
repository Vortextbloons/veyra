import { expect, it } from "vitest";
import { createLiveDecodeMeter, useLiveDecodeSpeed } from "@/modules/agents/live-decode-speed";

it("publishes at most four times per second and clears the estimate between calls", () => {
  const meter = createLiveDecodeMeter("test-session");
  const rate = () => useLiveDecodeSpeed.getState()["test-session"];
  try {
    meter.sample("x".repeat(50), 100, 200);
    expect(rate()).toBeUndefined();
    meter.sample("x".repeat(75), 100, 350);
    expect(rate()).toBe(100);
    meter.sample("x".repeat(100), 100, 400);
    expect(rate()).toBe(100);
    meter.sample("x".repeat(75), 100, 600);
    expect(rate()).toBe(120);
    meter.reset();
    expect(rate()).toBeUndefined();
    meter.sample("x".repeat(50), 1000, 1250);
    expect(rate()).toBe(40);
  } finally {
    meter.reset();
  }
});
