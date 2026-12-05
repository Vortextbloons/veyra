import type { WebSearchSpeedPreset } from "@/stores/slices/web-search-slice";

/**
 * The three memory behaviors exposed in Privacy & data, expressed in terms of
 * the two existing persisted flags. Deriving the mode keeps existing users'
 * choices intact: recall comes from the encrypted memory switch and automatic
 * collection from the background-jobs setting.
 */
export type MemoryMode = "off" | "recall" | "auto";

export function getMemoryMode(enabled: boolean, backgroundJobsEnabled: boolean): MemoryMode {
  if (!enabled) return "off";
  return backgroundJobsEnabled ? "auto" : "recall";
}

/**
 * The two standard result choices, mapped onto the existing search flags so
 * preferences saved before this UI change keep their behavior.
 */
export type SearchResultStyle = "quick" | "read";

export function getResultStyle(
  speedPreset: WebSearchSpeedPreset,
  fetchEnabled: boolean,
): SearchResultStyle {
  // Snippets-only normal mode is treated as Quick results until the user picks
  // a style; selecting it writes the full fast preset.
  return speedPreset === "fast" || !fetchEnabled ? "quick" : "read";
}

export function applyResultStyle(
  style: SearchResultStyle,
): { speedPreset: WebSearchSpeedPreset; fetchEnabled: boolean } {
  return style === "quick"
    ? { speedPreset: "fast", fetchEnabled: false }
    : { speedPreset: "normal", fetchEnabled: true };
}

export type UpdateActionState = {
  installing: boolean;
  downloading: boolean;
  downloadProgress: number | null;
  prepared: boolean;
  hasInstaller: boolean;
};

/** One label for the whole download → staged → restart flow. */
export function updateActionLabel(state: UpdateActionState): string {
  if (state.installing) return "Restarting Veyra…";
  if (state.downloading) {
    return state.downloadProgress == null
      ? "Downloading…"
      : `Downloading ${state.downloadProgress}%`;
  }
  if (!state.hasInstaller) return "Installer unavailable";
  return state.prepared ? "Restart to install" : "Install update";
}

export function updateActionDisabled(state: UpdateActionState): boolean {
  return state.installing || state.downloading || !state.hasInstaller;
}
