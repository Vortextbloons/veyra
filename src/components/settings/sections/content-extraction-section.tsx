import { SettingsCard, settingsButtonClass } from "../settings-ui";
import type { WebFetchCacheStats } from "@/modules/web-search/tauri-commands";

interface SearchCacheCardProps {
  cacheStats: WebFetchCacheStats | null;
  clearingCache: boolean;
  clearError: string;
  onClearCache: () => void;
}

/** Local page cache diagnostics, grouped with engine recovery under Troubleshoot search. */
export function SearchCacheCard({
  cacheStats,
  clearingCache,
  clearError,
  onClearCache,
}: SearchCacheCardProps) {
  return (
    <SettingsCard>
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-white">Local page cache</p>
          <p className="mt-0.5 text-[12px] text-[var(--color-text-dim)]">
            {cacheStats
              ? `${cacheStats.entries} ${cacheStats.entries === 1 ? "page" : "pages"} · ${(cacheStats.total_bytes / (1024 * 1024)).toFixed(2)} MB · kept 24 hours, capped at 50 MB`
              : "Extracted pages are kept for 24 hours, capped at 50 MB."}
          </p>
          {clearError && <p className="mt-1 text-[12px] text-red-300">{clearError}</p>}
        </div>
        <button
          type="button"
          onClick={onClearCache}
          disabled={clearingCache || !cacheStats || cacheStats.entries === 0}
          className={settingsButtonClass}
        >
          {clearingCache ? "Clearing…" : "Clear cache"}
        </button>
      </div>
    </SettingsCard>
  );
}
