import { useConnectivity } from "@/lib/connectivity/useConnectivity";
import {
  applyResultStyle,
  getResultStyle,
  type SearchResultStyle,
} from "@/lib/settings-derived";
import { useWebSearchSettings } from "./hooks/use-web-search-settings";
import { AdvancedSearchParameters } from "./sections/search-parameters-section";
import { AdvancedSourcesCard } from "./sections/advanced-search-bundle-section";
import { SearchCacheCard } from "./sections/content-extraction-section";
import { SearchEngineCard } from "./sections/search-engine-section";
import {
  SettingsCallout,
  SettingsCard,
  SettingsChoiceCards,
  SettingsPanel,
} from "./settings-ui";

const RESULT_STYLES: { id: SearchResultStyle; label: string; description: string }[] = [
  {
    id: "quick",
    label: "Quick results",
    description: "Three snippets, no page reading, and a smaller context budget. Best for a fast answer.",
  },
  {
    id: "first-page",
    label: "First available page",
    description: "Read the first usable page from the top results and include snippets for the rest.",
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
          <SettingsChoiceCards
            options={RESULT_STYLES}
            value={resultStyle}
            onChange={selectStyle}
            columns={3}
          />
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
