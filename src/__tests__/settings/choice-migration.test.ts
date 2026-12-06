import { describe, expect, it } from "vitest";
import { applyResultStyle, getMemoryMode, getResultStyle } from "@/lib/settings-derived";

describe("settings choice migration", () => {
  it("carries the two memory flags forward into the three memory choices", () => {
    expect(getMemoryMode(false, true)).toBe("off");
    expect(getMemoryMode(false, false)).toBe("off");
    expect(getMemoryMode(true, false)).toBe("recall");
    expect(getMemoryMode(true, true)).toBe("auto");
  });

  it("treats the saved fast preset and snippets-only mode as Quick results", () => {
    expect(getResultStyle("fast", true)).toBe("quick");
    expect(getResultStyle("normal", false)).toBe("quick");
    expect(getResultStyle("normal", true)).toBe("read");
    expect(getResultStyle("first-page", true)).toBe("first-page");
  });

  it("writes the full preset when a result style is chosen", () => {
    expect(applyResultStyle("quick")).toEqual({ speedPreset: "fast", fetchEnabled: false });
    expect(applyResultStyle("read")).toEqual({ speedPreset: "normal", fetchEnabled: true });
    expect(applyResultStyle("first-page")).toEqual({ speedPreset: "first-page", fetchEnabled: true });
  });
});
