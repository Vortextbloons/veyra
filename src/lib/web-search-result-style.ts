import type { WebSearchSpeedPreset } from "@/stores/slices/web-search-slice";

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
