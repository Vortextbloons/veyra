import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

export type BashAvailability = {
  available: boolean;
  shellPath: string | null;
  message: string | null;
  searched: string[];
};

/**
 * Whether the bundled Bash tool can actually run.
 *
 * Pi resolves Bash itself when a command executes; this mirrors the same search
 * so the interface can show an actionable message before a turn is wasted. A
 * failed probe is reported as unavailable rather than as a silent success.
 */
async function checkBashAvailable(): Promise<BashAvailability> {
  try {
    return await invoke<BashAvailability>("check_bash_available");
  } catch (error) {
    return {
      available: false,
      shellPath: null,
      message: `Could not check for Bash: ${error instanceof Error ? error.message : String(error)}`,
      searched: [],
    };
  }
}

/**
 * Caches the Bash probe for the session.
 *
 * Discovery only changes when the user installs or removes a shell, so one
 * check per app session is enough. A failed probe stays reported rather than
 * being retried on every render.
 */
let cached: BashAvailability | null = null;
let inFlight: Promise<BashAvailability> | null = null;

function probe(): Promise<BashAvailability> {
  inFlight ??= checkBashAvailable().then((result) => {
    cached = result;
    inFlight = null;
    return result;
  });
  return inFlight;
}

export function useBashAvailability(enabled: boolean): BashAvailability | null {
  const [availability, setAvailability] = useState<BashAvailability | null>(cached);

  useEffect(() => {
    if (!enabled || cached) return;
    let cancelled = false;
    // Resolution happens in a microtask, never synchronously in the effect.
    void probe().then((result) => {
      if (!cancelled) setAvailability(result);
    });
    return () => { cancelled = true; };
  }, [enabled]);

  return enabled ? availability : null;
}
