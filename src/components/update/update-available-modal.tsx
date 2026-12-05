import { useCallback } from "react";
import { open } from "@tauri-apps/plugin-shell";
import { ArrowUpRight, Loader2, X } from "lucide-react";
import { DialogSurface } from "@/components/dialog-surface";
import { MarkdownRenderer } from "@/components/markdown-renderer";
import {
  settingsButtonClass,
  settingsPrimaryButtonClass,
} from "@/components/settings/settings-ui";
import { formatReleaseDate, type AppReleaseInfo } from "@/lib/app-update";
import { useUpdateStore } from "@/stores/update-store";

type UpdateAvailableModalProps = {
  release: AppReleaseInfo;
  currentVersion: string | null;
  onClose: () => void;
};

type UpdateActionState = {
  installing: boolean;
  downloading: boolean;
  downloadProgress: number | null;
  prepared: boolean;
  hasInstaller: boolean;
};

/** One label for the whole download → staged → restart flow. */
function updateActionLabel(state: UpdateActionState): string {
  if (state.installing) return "Restarting Veyra…";
  if (state.downloading) {
    return state.downloadProgress == null
      ? "Downloading…"
      : `Downloading ${state.downloadProgress}%`;
  }
  if (!state.hasInstaller) return "Installer unavailable";
  return state.prepared ? "Restart to install" : "Install update";
}

function updateActionDisabled(state: UpdateActionState): boolean {
  return state.installing || state.downloading || !state.hasInstaller;
}

export function UpdateAvailableModal({
  release,
  currentVersion,
  onClose,
}: UpdateAvailableModalProps) {
  const downloading = useUpdateStore((s) => s.downloading);
  const installing = useUpdateStore((s) => s.installing);
  const downloadProgress = useUpdateStore((s) => s.downloadProgress);
  const preparedRelease = useUpdateStore((s) => s.preparedRelease);
  const installError = useUpdateStore((s) => s.installError);
  const installUpdate = useUpdateStore((s) => s.installUpdate);

  const prepared = preparedRelease?.version === release.version;
  const action = {
    installing,
    downloading,
    downloadProgress,
    prepared,
    hasInstaller: Boolean(release.downloadUrl),
  };
  const notes = release.releaseNotes.trim()
    ? release.releaseNotes
    : "No release notes were published for this version.";

  const handleInstall = useCallback(async () => {
    try {
      await installUpdate(release);
    } catch {
      // The store keeps the actionable message in `installError`.
    }
  }, [installUpdate, release]);

  const handleViewRelease = useCallback(async () => {
    await open(release.htmlUrl);
  }, [release.htmlUrl]);

  return (
    <DialogSurface
      open
      onClose={onClose}
      overlayClassName="fixed inset-0 z-[60] flex items-center justify-center bg-[var(--color-bg)]/70 p-4 backdrop-blur-md"
      panelClassName="relative flex h-[min(760px,88vh)] w-[min(760px,94vw)] flex-col overflow-hidden rounded-2xl border border-[var(--color-border-strong)] border-t-2 border-t-[var(--color-accent)] bg-[var(--color-panel)] shadow-2xl"
      ariaLabel="What's new in Veyra"
    >
      <header className="relative shrink-0 border-b border-[var(--color-border)] px-8 pb-5 pt-7 text-center">
        <p className="text-[10.5px] font-medium uppercase tracking-[0.14em] text-[var(--color-accent)]">
          Veyra {currentVersion ?? "…"} · Installed version
        </p>
        <h2 className="mt-2 text-[26px] font-semibold tracking-tight text-white">
          What’s new
        </h2>
        <p className="mt-1.5 text-[12px] text-[var(--color-text-dim)]">
          {release.name || `Veyra ${release.version}`} · Released{" "}
          {formatReleaseDate(release.publishedAt)}
        </p>
        <button
          type="button"
          onClick={onClose}
          className="absolute right-5 top-5 inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--color-border)] px-2.5 text-[11.5px] text-[var(--color-text-dim)] transition-colors hover:border-[var(--color-border-strong)] hover:text-white"
        >
          <X className="size-3.5" />
          Close
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
        <div className="mx-auto max-w-[62ch]">
          <MarkdownRenderer className="text-[13px] leading-relaxed text-[var(--color-text-dim)] [&_h2]:mt-6 [&_h2]:text-[15px] [&_h2]:text-white [&_h2]:first:mt-0 [&_li]:py-1 [&_li]:leading-relaxed [&_p]:py-1.5">
            {notes}
          </MarkdownRenderer>
        </div>
      </div>

      <footer className="flex shrink-0 items-center gap-3 border-t border-[var(--color-border)] px-8 py-4">
        <div className="min-w-0 flex-1 text-[11.5px] text-[var(--color-text-dim)]">
          {installError ? (
            <span className="text-rose-300">{installError}</span>
          ) : prepared ? (
            "Ready to install. Veyra will restart."
          ) : (
            `Veyra ${release.version}${release.downloadAssetName ? ` · ${release.downloadAssetName}` : ""}`
          )}
        </div>
        <button type="button" onClick={() => void handleViewRelease()} className={settingsButtonClass}>
          View on GitHub
          <ArrowUpRight className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void handleInstall()}
          disabled={updateActionDisabled(action)}
          className={settingsPrimaryButtonClass}
        >
          {(installing || downloading) && <Loader2 className="size-3.5 animate-spin" />}
          {updateActionLabel(action)}
        </button>
      </footer>
    </DialogSurface>
  );
}
