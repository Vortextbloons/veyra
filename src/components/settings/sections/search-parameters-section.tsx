import { SliderControl } from "@/components/ui/slider-control";
import { SettingsCard, SettingsRows, SettingRow } from "../settings-ui";

interface AdvancedSearchParametersProps {
  webSearchMaxResults: number;
  setWebSearchMaxResults: (v: number) => void;
  webSearchContextTokenLimit: number;
  setWebSearchContextTokenLimit: (v: number) => void;
  webSearchFetchCount: number;
  setWebSearchFetchCount: (v: number) => void;
  webSearchFetchMaxCharsPerSource: number;
  setWebSearchFetchMaxCharsPerSource: (v: number) => void;
  webSearchPerPageTimeoutSecs: number;
  setWebSearchPerPageTimeoutSecs: (secs: number) => void;
}

/** Budgets and limits. Quick results applies its own smaller caps regardless of these. */
export function AdvancedSearchParameters({
  webSearchMaxResults,
  setWebSearchMaxResults,
  webSearchContextTokenLimit,
  setWebSearchContextTokenLimit,
  webSearchFetchCount,
  setWebSearchFetchCount,
  webSearchFetchMaxCharsPerSource,
  setWebSearchFetchMaxCharsPerSource,
  webSearchPerPageTimeoutSecs,
  setWebSearchPerPageTimeoutSecs,
}: AdvancedSearchParametersProps) {
  return (
    <SettingsCard>
      <SettingsRows>
        <SettingRow
          stack
          label="Results per search"
          description="Ranked results collected per search. Quick results always uses three."
        >
          <SliderControl
            label="Results"
            value={webSearchMaxResults}
            onChange={setWebSearchMaxResults}
            min={1}
            max={12}
            step={1}
            formatValue={(n) => `${n}`}
          />
        </SettingRow>
        <SettingRow
          stack
          label="Result token budget"
          description="Maximum tokens of search material added to the conversation. Quick results uses 1,500."
        >
          <SliderControl
            label="Token budget"
            value={webSearchContextTokenLimit}
            onChange={setWebSearchContextTokenLimit}
            min={500}
            max={10000}
            step={250}
            formatValue={(n) => n.toLocaleString()}
          />
        </SettingRow>
        <SettingRow
          stack
          label="Pages per search"
          description="Top result pages opened when Read pages is selected. The reader uses at most three."
        >
          <SliderControl
            label="Pages"
            value={webSearchFetchCount}
            onChange={setWebSearchFetchCount}
            min={1}
            max={3}
            step={1}
            formatValue={(n) => `${n}`}
          />
        </SettingRow>
        <SettingRow
          stack
          label="Characters per page"
          description="Cap on extracted text from each page."
        >
          <SliderControl
            label="Characters"
            value={webSearchFetchMaxCharsPerSource}
            onChange={setWebSearchFetchMaxCharsPerSource}
            min={1000}
            max={50000}
            step={1000}
            formatValue={(n) => `${(n / 1000).toFixed(0)}K`}
          />
        </SettingRow>
        <SettingRow
          stack
          label="Page timeout"
          description="Seconds to wait for a page before falling back to its search snippet. The reader caps this at four seconds."
        >
          <SliderControl
            label="Timeout"
            value={webSearchPerPageTimeoutSecs}
            onChange={setWebSearchPerPageTimeoutSecs}
            min={2}
            max={4}
            step={1}
            formatValue={(n) => `${n}s`}
          />
        </SettingRow>
      </SettingsRows>
    </SettingsCard>
  );
}
