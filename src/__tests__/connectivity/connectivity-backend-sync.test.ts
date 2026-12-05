import { beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  preference: "offline" as "auto" | "online" | "offline",
  hydrated: true,
  invoke: vi.fn(async () => true),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: harness.invoke }));
vi.mock("@/lib/connectivity/provider-connectivity", () => ({
  ensureLocalProviderWhenOffline: vi.fn(),
}));
vi.mock("@/stores/settings-store", () => ({
  useSettingsStore: {
    getState: () => ({ connectivityPreference: harness.preference }),
    subscribe: vi.fn(() => vi.fn()),
    persist: {
      hasHydrated: () => harness.hydrated,
      onFinishHydration: vi.fn(() => vi.fn()),
    },
  },
}));

import { useConnectivityStore } from "@/stores/connectivity-store";

describe("connectivity state sync to Rust", () => {
  beforeEach(() => {
    harness.hydrated = true;
    harness.invoke.mockClear();
    useConnectivityStore.setState({
      systemOnline: "unknown",
      effectiveConnectivity: "offline",
      probing: false,
      consecutiveFailures: 0,
      previousEffectiveConnectivity: null,
      probeListenerStarted: false,
    });
  });

  it("pushes offline state and never probes while Offline", async () => {
    harness.preference = "offline";
    useConnectivityStore.getState().setSystemOnline(false);

    expect(harness.invoke).toHaveBeenCalledWith("set_connectivity_state", {
      preference: "offline",
      effective: "offline",
    });

    harness.invoke.mockClear();
    await useConnectivityStore.getState().refreshProbe();
    expect(harness.invoke).not.toHaveBeenCalled();
  });

  it("does not unlock backend network access before settings hydrate", () => {
    harness.preference = "online";
    harness.hydrated = false;
    useConnectivityStore.getState().setSystemOnline(true);
    expect(harness.invoke).not.toHaveBeenCalled();
  });

  it("pushes online state and keeps probing when online", async () => {
    harness.preference = "online";
    useConnectivityStore.getState().setSystemOnline(true);

    expect(harness.invoke).toHaveBeenCalledWith("set_connectivity_state", {
      preference: "online",
      effective: "online",
    });

    harness.invoke.mockClear();
    await useConnectivityStore.getState().refreshProbe();
    expect(harness.invoke).toHaveBeenCalledWith("probe_internet_connectivity");
  });
});
