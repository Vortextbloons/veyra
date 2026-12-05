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
