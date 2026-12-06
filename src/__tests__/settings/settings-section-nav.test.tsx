import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  SettingsSectionPane,
  SettingsSectionTabs,
} from "@/components/settings/settings-ui";
import { PAGES, SettingsPage } from "@/components/settings/settings-page";

describe("settings section navigation", () => {
  it("shows Skills in the normal sidebar and opens its library from a skills link", () => {
    expect(renderToStaticMarkup(<SettingsPage />)).toContain('aria-label="Skills"');

    const markup = renderToStaticMarkup(<SettingsPage section="skills" />);
    expect(markup).toContain('aria-current="page" aria-label="Skills"');
    expect(markup).toContain("New Skill");
    expect(markup).toContain("Import SKILL.md");
    expect(markup).toContain("Import ZIP");
  });

  it("names each page and gives it a distinct set of sections", () => {
    expect(Object.keys(PAGES)).toEqual([
      "app",
      "models",
      "chat",
      "tools",
      "privacy",
      "skills",
    ]);
    expect(PAGES.app.sections.map((section) => section.id)).toEqual([
      "appearance",
      "updates",
    ]);
    expect(PAGES.tools.sections.map((section) => section.id)).toEqual([
      "tools",
      "mode",
      "web-search",
      "connected",
      "decisions",
    ]);
    for (const page of Object.values(PAGES)) {
      expect(page.label.length).toBeGreaterThan(0);
      expect(page.sections.length).toBeGreaterThan(1);
      expect(new Set(page.sections.map((section) => section.id)).size).toBe(
        page.sections.length,
      );
    }
  });

  it("renders a tab per section and marks only the active one selected", () => {
    const markup = renderToStaticMarkup(
      <SettingsSectionTabs
        sections={PAGES.app.sections}
        activeId="updates"
        idPrefix="app"
        label="App sections"
        onSelect={vi.fn()}
      />,
    );

    expect(markup).toContain('role="tablist"');
    expect(markup).toContain('aria-label="App sections"');
    expect(markup).toContain('id="settings-tab-app-appearance"');
    expect(markup).toContain('id="settings-tab-app-updates"');
    expect(markup).toContain('aria-controls="settings-panel-app-appearance"');
    expect(markup.match(/aria-selected="true"/g)).toHaveLength(1);
  });

  it("keeps inactive panels mounted but hidden", () => {
    const visible = renderToStaticMarkup(
      <SettingsSectionPane id="memory" idPrefix="privacy" active>
        <p>Saved facts</p>
      </SettingsSectionPane>,
    );
    const hidden = renderToStaticMarkup(
      <SettingsSectionPane id="memory" idPrefix="privacy" active={false}>
        <p>Saved facts</p>
      </SettingsSectionPane>,
    );

    expect(visible).toContain('id="settings-panel-privacy-memory"');
    expect(visible).toContain("Saved facts");
    expect(visible).not.toContain("hidden");
    expect(hidden).toContain("Saved facts");
    expect(hidden).toContain("hidden");
  });
});
