import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { resolveEffectiveConnectivity } from "@/lib/connectivity/connectivity-service";
import type {
  ConnectivityPreference,
  EffectiveConnectivity,
  SystemOnlineStatus,
} from "@/lib/connectivity/connectivity-types";
import { ensureLocalProviderWhenOffline } from "@/lib/connectivity/provider-connectivity";
import { useSettingsStore } from "@/stores/settings-store";

const PROBE_INTERVAL_MS = 45_000;
const STARTUP_RETRY_MS = [2_000, 8_000] as const;
const DEBOUNCE_FAILURES = 2;

function navigatorReportsOnline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine;
}

function shouldMarkOfflineAfterFailure(
  consecutiveFailures: number,
  systemOnline: SystemOnlineStatus,
): boolean {
  if (consecutiveFailures >= DEBOUNCE_FAILURES) return true;
  // Privacy-safe default when we have no signal at all.
  if (systemOnline === "unknown" && !navigatorReportsOnline()) return true;
  return false;
}

type ConnectivityStore = {
  systemOnline: SystemOnlineStatus;
  probing: boolean;
  lastProbeAt: number | null;
  consecutiveFailures: number;
  effectiveConnectivity: EffectiveConnectivity;
  previousEffectiveConnectivity: EffectiveConnectivity | null;
  probeListenerStarted: boolean;
  setSystemOnline: (status: SystemOnlineStatus) => void;
  recomputeEffective: () => void;
  refreshProbe: () => Promise<void>;
  startProbeListener: () => () => void;
  consumeConnectivityTransition: () => EffectiveConnectivity | null;
};

function readPreference() {
  return useSettingsStore.getState().connectivityPreference;
}

/// Mirror the resolved state into Rust so native search/fetch commands enforce
/// the same Offline kill-switch as the UI. Fire-and-forget: a failed sync must
/// not break local-only features, and Rust fails closed until it is confirmed.
function syncBackendConnectivity(
  preference: ConnectivityPreference,
  effective: EffectiveConnectivity,
): void {
  // Startup probes begin before persisted settings hydrate. Sending the
  // default "auto" state then could briefly unlock network commands (and
  // prewarm the engine) for a user whose saved preference is Offline.
  if (!useSettingsStore.persist.hasHydrated()) return;
  void invoke("set_connectivity_state", { preference, effective }).catch(() => undefined);
}

function computeEffective(systemOnline: SystemOnlineStatus): EffectiveConnectivity {
  return resolveEffectiveConnectivity(readPreference(), systemOnline);
}

export const useConnectivityStore = create<ConnectivityStore>((set, get) => ({
  systemOnline: "unknown",
  probing: false,
  lastProbeAt: null,
  consecutiveFailures: 0,
  effectiveConnectivity: "offline",
  previousEffectiveConnectivity: null,
  probeListenerStarted: false,

  setSystemOnline: (status) => {
    const prev = get().effectiveConnectivity;
    const next = computeEffective(status);
    set({
      systemOnline: status,
      effectiveConnectivity: next,
      previousEffectiveConnectivity: prev !== next ? prev : get().previousEffectiveConnectivity,
    });
    syncBackendConnectivity(readPreference(), next);
    ensureLocalProviderWhenOffline();
  },

  recomputeEffective: () => {
    const prev = get().effectiveConnectivity;
    const next = computeEffective(get().systemOnline);
    set({
      effectiveConnectivity: next,
      previousEffectiveConnectivity: prev !== next ? prev : get().previousEffectiveConnectivity,
    });
    syncBackendConnectivity(readPreference(), next);
    ensureLocalProviderWhenOffline();
  },

  refreshProbe: async () => {
    if (!useSettingsStore.persist.hasHydrated()) return;
    if (readPreference() === "offline") return;
    if (get().probing) return;
    set({ probing: true });

    try {
      const online = await invoke<boolean>("probe_internet_connectivity");
      const { consecutiveFailures } = get();

      if (online) {
        get().setSystemOnline(true);
        set({ consecutiveFailures: 0, lastProbeAt: Date.now() });
        return;
      }

      const failures = consecutiveFailures + 1;
      if (shouldMarkOfflineAfterFailure(failures, get().systemOnline)) {
        get().setSystemOnline(false);
      }
      set({ consecutiveFailures: failures, lastProbeAt: Date.now() });
    } catch {
      const failures = get().consecutiveFailures + 1;
      if (shouldMarkOfflineAfterFailure(failures, get().systemOnline)) {
        get().setSystemOnline(false);
      }
      set({ consecutiveFailures: failures, lastProbeAt: Date.now() });
    } finally {
      set({ probing: false });
    }
  },

  startProbeListener: () => {
    if (get().probeListenerStarted) return () => undefined;
    set({ probeListenerStarted: true });
    syncBackendConnectivity(readPreference(), get().effectiveConnectivity);
    const unsubscribeHydration = useSettingsStore.persist.onFinishHydration(() => {
      syncBackendConnectivity(readPreference(), get().effectiveConnectivity);
      void get().refreshProbe();
    });
    let lastPreference = readPreference();

    const handleNavigatorOnline = () => {
      void get().refreshProbe();
    };

    const handleNavigatorOffline = () => {
      get().setSystemOnline(false);
      set({ consecutiveFailures: DEBOUNCE_FAILURES });
    };

    window.addEventListener("online", handleNavigatorOnline);
    window.addEventListener("offline", handleNavigatorOffline);

    if (!navigatorReportsOnline()) {
      get().setSystemOnline(false);
      set({ consecutiveFailures: DEBOUNCE_FAILURES });
    } else if (readPreference() === "auto") {
      // Optimistic hint while the Rust probe confirms reachability.
      get().setSystemOnline(true);
    }

    void get().refreshProbe();

    const startupRetryIds = STARTUP_RETRY_MS.map((delayMs) =>
      window.setTimeout(() => {
        void get().refreshProbe();
      }, delayMs),
    );

    const intervalId = window.setInterval(() => {
      void get().refreshProbe();
    }, PROBE_INTERVAL_MS);

    const unsubscribeSettings = useSettingsStore.subscribe(() => {
      const preference = readPreference();
      get().recomputeEffective();
      // Leaving Offline should re-check reachability instead of waiting for
      // the next 45-second tick.
      if (lastPreference === "offline" && preference !== "offline") {
        void get().refreshProbe();
      }
      lastPreference = preference;
    });

    return () => {
      window.removeEventListener("online", handleNavigatorOnline);
      window.removeEventListener("offline", handleNavigatorOffline);
      window.clearInterval(intervalId);
      for (const id of startupRetryIds) window.clearTimeout(id);
      unsubscribeSettings();
      unsubscribeHydration();
      set({ probeListenerStarted: false });
    };
  },

  consumeConnectivityTransition: () => {
    const { previousEffectiveConnectivity, effectiveConnectivity } = get();
    if (
      previousEffectiveConnectivity !== null &&
      previousEffectiveConnectivity !== effectiveConnectivity
    ) {
      set({ previousEffectiveConnectivity: null });
      return effectiveConnectivity;
    }
    return null;
  },
}));
