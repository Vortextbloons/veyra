import { Toggle } from "@/components/toggle";
import { SettingRow, SettingsCard, SettingsRows } from "../settings-ui";

interface AdvancedSourcesCardProps {
  advancedSearchBundleEnabled: boolean;
  setAdvancedSearchBundleEnabled: (v: boolean) => void;
  bundleArxivSearch: boolean;
  setBundleArxivSearch: (v: boolean) => void;
  bundleWikipediaSearch: boolean;
  setBundleWikipediaSearch: (v: boolean) => void;
}

/** Optional direct sources. Document formats are handled by the bundled extractor, not switches. */
export function AdvancedSourcesCard({
  advancedSearchBundleEnabled,
  setAdvancedSearchBundleEnabled,
  bundleArxivSearch,
  setBundleArxivSearch,
  bundleWikipediaSearch,
  setBundleWikipediaSearch,
}: AdvancedSourcesCardProps) {
  return (
    <SettingsCard>
      <SettingsRows>
        <SettingRow
          label="Advanced source bundle"
          description="Enables document extraction and direct sources. YouTube transcripts, PDF, Word, PowerPoint, Excel, and EPUB files are supported automatically when this is on."
        >
          <Toggle
            ariaLabel="Advanced source bundle"
            on={advancedSearchBundleEnabled}
            onChange={setAdvancedSearchBundleEnabled}
          />
        </SettingRow>
        {advancedSearchBundleEnabled && (
          <>
            <SettingRow
              label="ArXiv papers"
              description="Adds academic abstracts directly from ArXiv."
            >
              <Toggle ariaLabel="ArXiv papers" on={bundleArxivSearch} onChange={setBundleArxivSearch} />
            </SettingRow>
            <SettingRow
              label="Wikipedia articles"
              description="Adds full article text directly from Wikipedia."
            >
              <Toggle
                ariaLabel="Wikipedia articles"
                on={bundleWikipediaSearch}
                onChange={setBundleWikipediaSearch}
              />
            </SettingRow>
          </>
        )}
      </SettingsRows>
    </SettingsCard>
  );
}
