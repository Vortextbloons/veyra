import { useSettingsStore } from "@/stores/settings-store";
import { Toggle } from "@/components/toggle";
import {
  SettingRow,
  SettingsCallout,
  SettingsCard,
  SettingsHeader,
  SettingsPanel,
  SettingsRows,
  SettingsSectionPane,
  settingsButtonClass,
  settingsTextareaClass,
} from "./settings-ui";

export function ChatSettings({ activeSection = "instructions" }: { activeSection?: string }) {
  const defaultSystemPrompt = useSettingsStore((s) => s.defaultSystemPrompt);
  const setDefaultSystemPrompt = useSettingsStore((s) => s.setDefaultSystemPrompt);
  const systemPromptReplacesDefault = useSettingsStore((s) => s.systemPromptReplacesDefault);
  const setSystemPromptReplacesDefault = useSettingsStore((s) => s.setSystemPromptReplacesDefault);

  const openTools = useSettingsStore((s) => s.openSettings);

  const promptIsEmpty = !defaultSystemPrompt.trim();

  return (
    <div className="space-y-8">
      <SettingsHeader description="The instructions and behavior a new conversation starts with. Each chat can change these for itself." />

      <SettingsSectionPane id="instructions" idPrefix="chat" active={activeSection === "instructions"}>
      <SettingsPanel
        title="Default instructions"
        description="Your own instructions for every new conversation. Per-model prompts in Models override this text."
      >
        <SettingsCard>
          <div className="px-5 py-4">
            <label
              htmlFor="default-system-prompt"
              className="mb-2 block text-[13.5px] font-medium text-white"
            >
              Custom instructions
            </label>
            <textarea
              id="default-system-prompt"
              value={defaultSystemPrompt}
              onChange={(e) => setDefaultSystemPrompt(e.target.value)}
              rows={8}
              spellCheck={false}
              placeholder="You are a direct, technically precise assistant. Answer in plain language and skip the preamble."
              className={`${settingsTextareaClass} max-w-[980px]`}
            />
            <p className="mt-2 text-[12px] leading-relaxed text-[var(--color-text-dim)]">
              {systemPromptReplacesDefault
                ? "Sent as the only system prompt. Veyra's defaults and the runtime's built-in tool guidance are dropped, so tool use can become less reliable."
                : "Appended after Veyra's defaults. Leave empty to use Veyra's defaults only."}
            </p>
          </div>
        </SettingsCard>
        {systemPromptReplacesDefault && promptIsEmpty && (
          <div className="mt-3">
            <SettingsCallout tone="warning" title="No custom prompt yet">
              The toggle is on but the box is empty, so chats run on the runtime's built-in prompt
              with none of Veyra's defaults.
            </SettingsCallout>
          </div>
        )}
      </SettingsPanel>
      </SettingsSectionPane>

      <SettingsSectionPane id="new-chats" idPrefix="chat" active={activeSection === "new-chats"}>
      <SettingsPanel
        title="New chats"
        description="Web search, files and previews, and choices are tool defaults now."
      >
        <SettingsCard>
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <p className="min-w-0 max-w-[62ch] text-[12.5px] leading-relaxed text-[var(--color-text-dim)]">
              Turn those groups on or off together in Tools &amp; access. Each chat can still override
              what it needs from the composer.
            </p>
            <button type="button" onClick={() => openTools("tools")} className={settingsButtonClass}>
              Open Tools &amp; access
            </button>
          </div>
        </SettingsCard>
      </SettingsPanel>
      </SettingsSectionPane>

      <SettingsSectionPane id="advanced" idPrefix="chat" active={activeSection === "advanced"}>
      <SettingsPanel
        title="Advanced options"
        description="Only change this if you want to replace Veyra's own instructions completely."
      >
        <SettingsCard>
          <SettingsRows>
            <SettingRow
              label="Use instructions as the only system prompt"
              description="Replaces the default prompt completely instead of adding to it. Tool guidance from Veyra's defaults is dropped too."
            >
              <Toggle
                ariaLabel="Use as the only system prompt"
                on={systemPromptReplacesDefault}
                onChange={setSystemPromptReplacesDefault}
              />
            </SettingRow>
          </SettingsRows>
        </SettingsCard>
      </SettingsPanel>
      </SettingsSectionPane>
    </div>
  );
}
