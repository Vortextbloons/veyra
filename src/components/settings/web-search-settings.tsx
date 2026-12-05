import { Check } from "lucide-react";
import { useConnectivity } from "@/lib/connectivity/useConnectivity";
import {
  applyResultStyle,
  getResultStyle,
  type SearchResultStyle,
} from "@/lib/web-search-result-style";
import { useWebSearchSettings } from "./hooks/use-web-search-settings";
import { AdvancedSearchParameters } from "./sections/search-parameters-section";
import { AdvancedSourcesCard } from "./sections/advanced-search-bundle-section";
import { SearchCacheCard } from "./sections/content-extraction-section";
import { SearchEngineCard } from "./sections/search-engine-section";
import {
  SettingsCallout,
  SettingsCard,
  SettingsPanel,
} from "./settings-ui";

const RESULT_STYLES: { id: SearchResultStyle; label: string; description: string }[] = [
  {
    id: "quick",
    label: "Quick results",
    description: "Three snippets, no page reading, and a smaller context budget. Best for a fast answer.",
  },
  {
    id: "read",
    label: "Read pages",
    description: "More results and the text of the top pages. Slower, but the model gets real page content.",
  },
];

export function WebSearchSettings() {
  const settings = useWebSearchSettings();
  const { effectiveConnectivity } = useConnectivity();
  const isConnectivityOffline = effectiveConnectivity === "offline";

  const resultStyle = getResultStyle(
    settings.webSearchSpeedPreset,
    settings.webSearchFetchEnabled,
  );

  const selectStyle = (style: SearchResultStyle) => {
    const next = applyResultStyle(style);
    settings.setWebSearchSpeedPreset(next.speedPreset);
    settings.setWebSearchFetchEnabled(next.fetchEnabled);
  };

  return (
    <>
      {isConnectivityOffline && (
        <SettingsCallout tone="warning" title="Offline mode is active">
          Web search stays disabled while offline. Searches resume when connectivity returns.
        </SettingsCallout>
      )}

      <SettingsPanel
        title="Search results"
        description="Choose what a search brings back. New chats start with search on or off from Chat defaults."
      >
        <SettingsCard>
          <div className="grid gap-2 p-3 sm:grid-cols-2">
            {RESULT_STYLES.map((style) => {
              const selected = resultStyle === style.id;
              return (
                <button
                  key={style.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => selectStyle(style.id)}
                  className={`rounded-lg border px-4 py-3 text-left transition-colors ${
                    selected
                      ? "border-[var(--color-accent)]/50 bg-[var(--color-accent)]/[0.08]"
                      : "border-[var(--color-border)] bg-[var(--color-bg)]/40 hover:border-[var(--color-border-strong)]"
                  }`}
                >
                  <span className="flex items-center gap-2 text-[13px] font-medium text-white">
                    {selected && <Check className="size-3.5 text-[var(--color-focus)]" />}
                    {style.label}
                  </span>
                  <span className="mt-1 block text-[12px] leading-relaxed text-[var(--color-text-dim)]">
                    {style.description}
                  </span>
                </button>
              );
            })}
          </div>
        </SettingsCard>
      </SettingsPanel>

      <SettingsPanel
        title="Advanced search"
        description="Budgets and optional sources. Quick results applies its own smaller caps regardless of these values."
      >
        <div className="space-y-4">
          <AdvancedSearchParameters
            webSearchMaxResults={settings.webSearchMaxResults}
            setWebSearchMaxResults={settings.setWebSearchMaxResults}
            webSearchContextTokenLimit={settings.webSearchContextTokenLimit}
            setWebSearchContextTokenLimit={settings.setWebSearchContextTokenLimit}
            webSearchFetchCount={settings.webSearchFetchCount}
            setWebSearchFetchCount={settings.setWebSearchFetchCount}
            webSearchFetchMaxCharsPerSource={settings.webSearchFetchMaxCharsPerSource}
            setWebSearchFetchMaxCharsPerSource={settings.setWebSearchFetchMaxCharsPerSource}
            webSearchPerPageTimeoutSecs={settings.webSearchPerPageTimeoutSecs}
            setWebSearchPerPageTimeoutSecs={settings.setWebSearchPerPageTimeoutSecs}
          />
          <AdvancedSourcesCard
            advancedSearchBundleEnabled={settings.advancedSearchBundleEnabled}
            setAdvancedSearchBundleEnabled={settings.setAdvancedSearchBundleEnabled}
            bundleArxivSearch={settings.bundleArxivSearch}
            setBundleArxivSearch={settings.setBundleArxivSearch}
            bundleWikipediaSearch={settings.bundleWikipediaSearch}
            setBundleWikipediaSearch={settings.setBundleWikipediaSearch}
          />
        </div>
      </SettingsPanel>

      <SettingsPanel
        title="Troubleshoot search"
        description="The bundled search engine starts with Veyra. Restart it, read its logs, or clear the local page cache."
      >
        <div className="space-y-4">
          <SearchEngineCard
            engineStatus={settings.engineStatus}
            engineAction={settings.engineAction}
            engineError={settings.engineError}
            engineLogs={settings.engineLogs}
            onRestart={settings.handleRestartEngine}
            onLoadLogs={settings.handleLoadLogs}
          />
          <SearchCacheCard
            cacheStats={settings.cacheStats}
            clearingCache={settings.clearingCache}
            clearError={settings.clearError}
            onClearCache={settings.handleClearCache}
          />
        </div>
      </SettingsPanel>
    </>
  );
}
