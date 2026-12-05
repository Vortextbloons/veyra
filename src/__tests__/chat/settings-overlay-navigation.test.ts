import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  });
});

import { useSettingsStore } from "@/stores/settings-store";

describe("settings overlay navigation", () => {
  afterEach(() => {
    useSettingsStore.setState({ activeNav: "chat" });
  });

  it("never persists an open settings overlay", () => {
    useSettingsStore.setState({ activeNav: "settings" });
    const partialize = useSettingsStore.persist.getOptions().partialize;
    expect(partialize).toBeDefined();
    expect((partialize?.(useSettingsStore.getState()) as { activeNav?: string } | undefined)?.activeNav).toBe("chat");
  });

  it("lands on chat when rehydrating a previously open settings overlay", () => {
    const merge = useSettingsStore.persist.getOptions().merge;
    expect(merge).toBeDefined();
    const merged = merge?.({ activeNav: "settings" }, useSettingsStore.getState());
    expect(merged?.activeNav).toBe("chat");
  });
});
