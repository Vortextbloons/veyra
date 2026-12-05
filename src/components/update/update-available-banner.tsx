import { useCallback, useState } from "react";
import { ArrowRight, ArrowUpCircle, Loader2, RefreshCw, X } from "lucide-react";
import { useSettingsStore } from "@/stores/settings-store";
import { useUpdateStore } from "@/stores/update-store";
import { UpdateAvailableModal } from "./update-available-modal";

export function UpdateAvailableBanner() {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const result = useUpdateStore((s) => s.result);
  const checking = useUpdateStore((s) => s.checking);
  const currentVersion = useUpdateStore((s) => s.currentVersion);
  const checkForUpdates = useUpdateStore((s) => s.checkForUpdates);
  const dismissedUpdateVersion = useSettingsStore((s) => s.dismissedUpdateVersion);
  const dismissUpdateVersion = useSettingsStore((s) => s.dismissUpdateVersion);

  const latest = result?.status === "update-available" ? result.latest : null;
  const installedVersion =
    result?.status === "update-available" ? result.currentVersion : currentVersion;
  const visible = latest !== null && dismissedUpdateVersion !== latest.version;

  const openDetails = useCallback(() => setDetailsOpen(true), []);
  const closeDetails = useCallback(() => setDetailsOpen(false), []);

  const handleDismiss = useCallback(() => {
    setDetailsOpen(false);
    if (latest) dismissUpdateVersion(latest.version);
  }, [dismissUpdateVersion, latest]);

  if (!visible || !latest) {
    return null;
  }

  return (
    <>
      <div className="flex shrink-0 items-center gap-3 border-b border-[var(--color-border)] bg-[var(--color-accent-wash)] px-4 py-2">
        <button
          type="button"
          onClick={openDetails}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-accent)]"
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
            <ArrowUpCircle className="size-4" />
          </span>
          <span className="min-w-0">
            <span className="block text-[12.5px] font-medium text-white">
              Update available — Veyra {latest.version}
            </span>
            <span className="block truncate text-[11px] text-[var(--color-text-dim)]">
              See what’s new and choose when to install
            </span>
          </span>
        </button>

        <button
          type="button"
          onClick={openDetails}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--color-border)] px-2.5 text-[11.5px] font-medium text-[var(--color-text)] transition-colors hover:border-[var(--color-border-strong)] hover:text-white"
        >
          View changes
          <ArrowRight className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void checkForUpdates({ skipIfOffline: false })}
          disabled={checking}
          aria-label="Check for updates again"
          className="grid size-7 shrink-0 place-items-center rounded-md text-[var(--color-text-dim)] transition-colors hover:bg-white/[0.05] hover:text-white disabled:opacity-50"
        >
          {checking ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <RefreshCw className="size-3.5" />
          )}
        </button>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss update notification"
          className="grid size-7 shrink-0 place-items-center rounded-md text-[var(--color-text-dim)] transition-colors hover:bg-white/[0.05] hover:text-white"
        >
          <X className="size-3.5" />
        </button>
      </div>

      {detailsOpen && (
        <UpdateAvailableModal
          release={latest}
          currentVersion={installedVersion}
          onClose={closeDetails}
        />
      )}
    </>
  );
}
