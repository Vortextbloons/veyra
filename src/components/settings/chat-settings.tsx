import { useSettingsStore } from "@/stores/settings-store";
import { Toggle } from "@/components/toggle";
import {
  SettingRow,
  SettingsCallout,
  SettingsCard,
  SettingsHeader,
  SettingsPanel,
  SettingsRows,
  settingsTextareaClass,
} from "./settings-ui";

export function ChatSettings() {
  const defaultSystemPrompt = useSettingsStore((s) => s.defaultSystemPrompt);
  const setDefaultSystemPrompt = useSettingsStore((s) => s.setDefaultSystemPrompt);
  const systemPromptReplacesDefault = useSettingsStore((s) => s.systemPromptReplacesDefault);
  const setSystemPromptReplacesDefault = useSettingsStore((s) => s.setSystemPromptReplacesDefault);

  const defaultWebSearchEnabled = useSettingsStore((s) => s.defaultWebSearchEnabled);
  const setDefaultWebSearchEnabled = useSettingsStore((s) => s.setDefaultWebSearchEnabled);
  const artifactsEnabled = useSettingsStore((s) => s.artifactsEnabled);
  const setArtifactsEnabled = useSettingsStore((s) => s.setArtifactsEnabled);
  const interactiveAnswersEnabled = useSettingsStore((s) => s.interactiveAnswersEnabled);
  const setInteractiveAnswersEnabled = useSettingsStore((s) => s.setInteractiveAnswersEnabled);

  const promptIsEmpty = !defaultSystemPrompt.trim();

  return (
    <div className="space-y-8">
      <SettingsHeader
        title="Chat defaults"
        description="The instructions and behavior a new conversation starts with. Each chat can change these for itself."
      />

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

      <SettingsPanel
        title="New chats"
        description="These are defaults. Turn any of them on or off for one chat from the composer."
      >
        <SettingsCard>
          <SettingsRows>
            <SettingRow
              label="Web search in new chats"
              description="Start new chats with web search on. The model still decides when a search is needed, and connectivity can block it."
            >
              <Toggle
                ariaLabel="Web search in new chats"
                on={defaultWebSearchEnabled}
                onChange={setDefaultWebSearchEnabled}
              />
            </SettingRow>
            <SettingRow
              label="Create files and previews"
              description="Let the model display interactive HTML in chat and attach files you can download."
            >
              <Toggle
                ariaLabel="Create files and previews"
                on={artifactsEnabled}
                onChange={setArtifactsEnabled}
              />
            </SettingRow>
            <SettingRow
              label="Ask with choices"
              description="Let the model ask multiple-choice questions inside chat when a decision would change the outcome."
            >
              <Toggle
                ariaLabel="Ask with choices"
                on={interactiveAnswersEnabled}
                onChange={setInteractiveAnswersEnabled}
              />
            </SettingRow>
          </SettingsRows>
        </SettingsCard>
      </SettingsPanel>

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
    </div>
  );
}
