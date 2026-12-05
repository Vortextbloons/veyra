import { useEffect, useState } from "react";
import { useProviderStore } from "@/stores/provider-store";
import { useSettingsStore } from "@/stores/settings-store";
import type { ModelSettings } from "@/stores/settings-store";
import { AlertTriangle, Check, ChevronDown, Eye, Star } from "lucide-react";
import { SliderControl } from "@/components/ui/slider-control";
import { formatContextWindow } from "@/lib/format-tokens";
import { CloudProvidersSettings } from "@/components/settings/cloud-providers-settings";
import { getProviderAdapter } from "@/lib/providers";
import { isProviderAllowedForConnectivity } from "@/lib/connectivity/provider-connectivity";
import type { ModelInfo } from "@/modules/chat/chat-types";
import {
  EmptyState,
  SettingsCard,
  SettingsHeader,
  SettingsPanel,
  SettingsSectionPane,
  StatusPill,
  settingsButtonClass,
  settingsTextareaClass,
} from "./settings-ui";

type SamplingKey =
  | "temperature"
  | "topP"
  | "repetitionPenalty"
  | "maxTokens"
  | "contextLength"
  | "reservedOutputTokens";

type SamplingControl = {
  key: SamplingKey;
  label: string;
  overrideLabel?: string;
  description: string;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
};

/** One source of truth for the global sliders and the per-model overrides. */
const SAMPLING_CONTROLS: SamplingControl[] = [
  {
    key: "temperature",
    label: "Temperature",
    description: "Lower is more focused, higher is more creative.",
    min: 0,
    max: 2,
    step: 0.05,
    format: (n) => n.toFixed(2),
  },
  {
    key: "topP",
    label: "Top-p",
    description: "Nucleus sampling. 1.0 keeps the full distribution.",
    min: 0,
    max: 1,
    step: 0.05,
    format: (n) => n.toFixed(2),
  },
  {
    key: "repetitionPenalty",
    label: "Repetition penalty",
    description: "1.0 applies no penalty; higher discourages repeats.",
    min: 1,
    max: 2,
    step: 0.05,
    format: (n) => n.toFixed(2),
  },
  {
    key: "maxTokens",
    label: "Max output tokens",
    description: "Upper bound on a single reply. 0 leaves it to the model.",
    min: 0,
    max: 131072,
    step: 64,
    format: (n) => (n === 0 ? "Unlimited" : n.toLocaleString()),
  },
  {
    key: "contextLength",
    label: "Conversation context window",
    overrideLabel: "Context window",
    description: "Auto uses the loaded model's own window.",
    min: 0,
    max: 2097152,
    step: 512,
    format: (n) => (n === 0 ? "Auto" : formatContextWindow(n)),
  },
  {
    key: "reservedOutputTokens",
    label: "Response reserve",
    description: "Tokens kept free for the reply when budgeting context.",
    min: 256,
    max: 131072,
    step: 256,
    format: (n) => n.toLocaleString(),
  },
];

const SAMPLING_BY_KEY = Object.fromEntries(
  SAMPLING_CONTROLS.map((control) => [control.key, control]),
) as Record<SamplingKey, SamplingControl>;

const GLOBAL_CONTROL_GROUPS: { title: string; keys: SamplingKey[]; stopSequences?: boolean }[] = [
  { title: "Sampling", keys: ["temperature", "topP", "repetitionPenalty"] },
  { title: "Output", keys: ["maxTokens"], stopSequences: true },
  { title: "Context", keys: ["contextLength", "reservedOutputTokens"] },
];

function hasOverrides(override: ModelSettings | undefined): boolean {
  return (
    !!override &&
    (override.temperature != null ||
      override.contextLength != null ||
      override.maxTokens != null ||
      override.topP != null ||
      override.repetitionPenalty != null ||
      (override.stopSequences && override.stopSequences.length > 0) ||
      override.reservedOutputTokens != null ||
      Boolean(override.systemPrompt))
  );
}

function BackgroundModelSettings({ active }: { active: boolean }) {
  const providers = useProviderStore((state) => state.providers);
  const selectedProvider = useProviderStore((state) => state.selectedProvider);
  const models = useProviderStore((state) => state.models);
  const providerId = useSettingsStore((state) => state.backgroundProviderId);
  const modelId = useSettingsStore((state) => state.backgroundModelId);
  const setProvider = useSettingsStore((state) => state.setBackgroundProviderId);
  const setModel = useSettingsStore((state) => state.setBackgroundModelId);
  const [catalog, setCatalog] = useState<{ providerId: string; models: ModelInfo[]; failed: boolean }>();
  useEffect(() => {
    if (!active || !providerId) return;
    let cancelled = false;
    async function loadModels() {
      try {
        const adapter = getProviderAdapter(providerId);
        if (!adapter || !isProviderAllowedForConnectivity(providerId)) throw new Error("Provider unavailable");
        const models = await adapter.fetchModels();
        if (!cancelled) setCatalog({ providerId, models, failed: false });
      } catch {
        if (!cancelled) setCatalog({ providerId, models: [], failed: true });
      }
    }
    void loadModels();
    return () => { cancelled = true; };
  }, [active, providerId]);
  const fetched = catalog?.providerId === providerId ? catalog : undefined;
  const choices = providerId === selectedProvider && models.length ? models : fetched?.models ?? [];
  const inputClass = "mt-1.5 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text)]";

  return (
    <SettingsPanel
      title="Background model"
      description="Used for automatic chat titles and memory extraction when enabled. A cloud provider receives the prompt text needed for those tasks."
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-xs text-[var(--color-text-dim)]">
          Provider
          <select className={inputClass} value={providerId} onChange={(event) => setProvider(event.target.value)}>
            <option value="">Use chat model</option>
            {providerId && !providers.some((provider) => provider.id === providerId) && (
              <option value={providerId}>Unavailable provider</option>
            )}
            {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
          </select>
        </label>
        {providerId && (
          <label className="text-xs text-[var(--color-text-dim)]">
            Model
            <select className={inputClass} value={modelId} onChange={(event) => setModel(event.target.value)}>
              <option value="">{choices.length ? "Select a model" : fetched?.failed ? "Could not load models" : fetched ? "No models available" : "Loading models…"}</option>
              {modelId && !choices.some((model) => model.id === modelId) && <option value={modelId}>{modelId}</option>}
              {choices.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
            </select>
          </label>
        )}
      </div>
      {providerId && !modelId && <p className="mt-2 text-xs text-[var(--color-text-dim)]">Uses the chat model until you select a background model.</p>}
    </SettingsPanel>
  );
}

export function ModelsSettings({ activeSection = "local" }: { activeSection?: string }) {
  const providers = useProviderStore((s) => s.providers);
  const selectedProvider = useProviderStore((s) => s.selectedProvider);
  const models = useProviderStore((s) => s.models);
  const selectedModel = useProviderStore((s) => s.selectedModel);
  const connectionPhase = useProviderStore((s) => s.connectionPhase);
  const connectionError = useProviderStore((s) => s.connectionError);
  const reconnectProvider = useProviderStore((s) => s.reconnectProvider);
  const startProviderServer = useProviderStore((s) => s.startProviderServer);
  const setSelectedModel = useProviderStore((s) => s.setSelectedModel);

  const defaultTemperature = useSettingsStore((s) => s.defaultTemperature);
  const setDefaultTemperature = useSettingsStore((s) => s.setDefaultTemperature);
  const defaultContextLength = useSettingsStore((s) => s.defaultContextLength);
  const setDefaultContextLength = useSettingsStore((s) => s.setDefaultContextLength);
  const defaultMaxTokens = useSettingsStore((s) => s.defaultMaxTokens);
  const setDefaultMaxTokens = useSettingsStore((s) => s.setDefaultMaxTokens);
  const defaultTopP = useSettingsStore((s) => s.defaultTopP);
  const setDefaultTopP = useSettingsStore((s) => s.setDefaultTopP);
  const defaultRepetitionPenalty = useSettingsStore((s) => s.defaultRepetitionPenalty);
  const setDefaultRepetitionPenalty = useSettingsStore((s) => s.setDefaultRepetitionPenalty);
  const defaultStopSequences = useSettingsStore((s) => s.defaultStopSequences);
  const setDefaultStopSequences = useSettingsStore((s) => s.setDefaultStopSequences);
  const defaultReservedOutputTokens = useSettingsStore((s) => s.defaultReservedOutputTokens);
  const setDefaultReservedOutputTokens = useSettingsStore((s) => s.setDefaultReservedOutputTokens);

  const globalValues: Record<SamplingKey, number> = {
    temperature: defaultTemperature,
    topP: defaultTopP,
    repetitionPenalty: defaultRepetitionPenalty,
    maxTokens: defaultMaxTokens,
    contextLength: defaultContextLength,
    reservedOutputTokens: defaultReservedOutputTokens,
  };
  const globalSetters: Record<SamplingKey, (value: number) => void> = {
    temperature: setDefaultTemperature,
    topP: setDefaultTopP,
    repetitionPenalty: setDefaultRepetitionPenalty,
    maxTokens: setDefaultMaxTokens,
    contextLength: setDefaultContextLength,
    reservedOutputTokens: setDefaultReservedOutputTokens,
  };

  const currentProvider = providers.find((p) => p.id === selectedProvider);
  const localProvider = providers.find((p) => p.id === "lm-studio");
  const isConnected = currentProvider?.status === "connected";
  const isConnecting = connectionPhase === "connecting";
  const localConnected = localProvider?.status === "connected";
  const localStatus = localConnected ? "connected" : isConnecting ? "connecting" : "disconnected";
  const showLocalError = selectedProvider === "lm-studio" && connectionError;

  return (
    <div className="space-y-8">
      <SettingsHeader
        description="Connect a local or cloud provider. Star models from the picker in chat; advanced sampling and token settings live below."
        actions={
          <StatusPill
            tone={isConnected ? "success" : isConnecting ? "warning" : "danger"}
            size="lg"
            label={
              <>
                {currentProvider?.name ?? "No provider"}
                <span className="opacity-60">
                  {isConnecting ? "connecting" : isConnected ? "connected" : "disconnected"}
                </span>
              </>
            }
          />
        }
      />

      <SettingsSectionPane id="local" idPrefix="models" active={activeSection === "local"}>
      <SettingsPanel
        title="Local connection"
        description="LM Studio runs models on this machine. Prompts stay here unless you switch to a cloud provider."
      >
        <SettingsCard>
          <div className="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[13.5px] font-medium text-white">{localProvider?.name ?? "LM Studio"}</p>
                <StatusPill
                  tone={
                    localConnected
                      ? "success"
                      : localStatus === "connecting"
                        ? "warning"
                        : "danger"
                  }
                  label={localStatus}
                />
                {selectedProvider === "lm-studio" && (
                  <span className="text-[11.5px] text-[var(--color-text-dim)]">active</span>
                )}
              </div>
              <p className="mt-0.5 font-mono text-[11.5px] text-[var(--color-text-dim)]">
                Local server on this machine
              </p>
              <p className="mt-1 text-[12.5px] text-[var(--color-text-dim)]">
                {selectedProvider === "lm-studio" && selectedModel
                  ? `Using ${selectedModel}`
                  : "Load a model in LM Studio to list it here."}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void reconnectProvider("lm-studio")}
                disabled={selectedProvider === "lm-studio" && isConnecting}
                className={settingsButtonClass}
              >
                Reconnect
              </button>
              <button
                type="button"
                onClick={() => void startProviderServer("lm-studio")}
                disabled={selectedProvider === "lm-studio" && isConnecting}
                className={settingsButtonClass}
              >
                Start server
              </button>
            </div>
          </div>
          {showLocalError && (
            <div className="flex items-start gap-2 border-t border-red-500/20 bg-red-500/[0.07] px-5 py-3 text-[12.5px] leading-relaxed text-red-200">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>{connectionError}</span>
            </div>
          )}
        </SettingsCard>
      </SettingsPanel>
      </SettingsSectionPane>

      <SettingsSectionPane id="cloud" idPrefix="models" active={activeSection === "cloud"}>
        <CloudProvidersSettings />
      </SettingsSectionPane>

      <SettingsSectionPane id="advanced" idPrefix="models" active={activeSection === "advanced"}>
      <BackgroundModelSettings active={activeSection === "advanced"} />
      <SettingsPanel
        title="Advanced model settings"
        description="Sampling, token budgets, and per-model overrides. Models decide how much of this they honor."
      >
        <div className="space-y-8">
          <section>
            <h3 className="mb-1 text-[13px] font-semibold text-white">Global defaults</h3>
            <p className="mb-3 text-[12.5px] leading-relaxed text-[var(--color-text-dim)]">
              Applied to every model that has no override.
            </p>
            <div className="grid auto-rows-fr gap-4 md:grid-cols-2 xl:grid-cols-3">
              {GLOBAL_CONTROL_GROUPS.map((group) => (
                <SettingsCard key={group.title} className="flex h-full flex-col">
                  <div className="border-b border-[var(--color-border)] px-5 py-3">
                    <p className="text-[13px] font-medium text-white">{group.title}</p>
                  </div>
                  <div className="flex flex-1 flex-col justify-between gap-5 px-5 py-4">
                    {group.keys.map((key) => {
                      const control = SAMPLING_BY_KEY[key];
                      return (
                        <SliderControl
                          key={control.key}
                          label={control.label}
                          description={control.description}
                          value={globalValues[control.key]}
                          onChange={globalSetters[control.key]}
                          min={control.min}
                          max={control.max}
                          step={control.step}
                          formatValue={control.format}
                        />
                      );
                    })}
                    {group.stopSequences && (
                      <StopSequencesInput
                        value={defaultStopSequences}
                        onChange={setDefaultStopSequences}
                      />
                    )}
                  </div>
                </SettingsCard>
              ))}
            </div>
          </section>

          <section>
            <h3 className="mb-1 text-[13px] font-semibold text-white">Per-model overrides</h3>
            <p className="mb-3 text-[12.5px] leading-relaxed text-[var(--color-text-dim)]">
              {models.length > 0
                ? `${models.length} model${models.length === 1 ? "" : "s"} available from ${currentProvider?.name ?? "the active provider"}. Expand one to tune it.`
                : "Override the global defaults for a single model."}
            </p>
            {models.length === 0 ? (
          <SettingsCard>
            <EmptyState
              title={isConnected ? "No models found" : "Connect a provider first"}
              description={
                isConnected
                  ? "Load a model in your provider, then reconnect to list it here."
                  : "Models from cloud providers and LM Studio appear here once connected."
              }
            />
          </SettingsCard>
        ) : (
          <SettingsCard>
            <div className="divide-y divide-[var(--color-border)]">
              {models.map((model) => (
                <ModelOverrideRow
                  key={model.id}
                  model={model}
                  isActive={model.id === selectedModel}
                  onSelect={() => setSelectedModel(model.id)}
                />
              ))}
            </div>
          </SettingsCard>
            )}
          </section>
        </div>
      </SettingsPanel>
      </SettingsSectionPane>
    </div>
  );
}

function ModelOverrideRow({
  model,
  isActive,
  onSelect,
}: {
  model: { id: string; name: string; contextWindow?: number; size?: string; supportsImages?: boolean };
  isActive: boolean;
  onSelect: () => void;
}) {
  const [expanded, setExpanded] = useState(false);

  const modelOverrides = useSettingsStore((s) => s.modelOverrides);
  const setModelOverride = useSettingsStore((s) => s.setModelOverride);
  const clearModelOverride = useSettingsStore((s) => s.clearModelOverride);
  const getModelSettings = useSettingsStore((s) => s.getModelSettings);
  const favoriteModels = useSettingsStore((s) => s.favoriteModels);
  const toggleFavoriteModel = useSettingsStore((s) => s.toggleFavoriteModel);

  const override = modelOverrides[model.id];
  const resolved = getModelSettings(model.id);
  const isFavorite = favoriteModels.includes(model.id);

  const hasAnyCustom = hasOverrides(override);

  const update = (patch: ModelSettings) => {
    setModelOverride(model.id, { ...override, ...patch });
  };

  const updateSampling = (key: SamplingKey, value: number) => {
    setModelOverride(model.id, { ...override, [key]: value } as ModelSettings);
  };

  return (
    <div>
      <div className="flex items-center gap-2 px-3 py-2.5">
        <button
          type="button"
          onClick={onSelect}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-white/[0.03]"
        >
          <span
            className={`grid size-5 shrink-0 place-items-center rounded-full border ${
              isActive
                ? "border-[var(--color-accent)] bg-[var(--color-accent)]/20 text-[var(--color-focus)]"
                : "border-[var(--color-border-strong)] text-transparent"
            }`}
          >
            <Check className="size-3" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-white">{model.name}</span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-[var(--color-text-dim)]">
              {model.size && <span>{model.size}</span>}
              {model.contextWindow && <span>{formatContextWindow(model.contextWindow)} context</span>}
              {model.supportsImages && (
                <span className="inline-flex items-center gap-1">
                  <Eye className="size-3" /> vision
                </span>
              )}
              {hasAnyCustom && <span className="text-amber-400">custom</span>}
            </span>
          </span>
        </button>
        <button
          type="button"
          aria-label={isFavorite ? `Unstar ${model.name}` : `Star ${model.name}`}
          onClick={() => toggleFavoriteModel(model.id)}
          className={`grid size-7 shrink-0 place-items-center rounded-md transition-colors hover:bg-white/[0.06] ${
            isFavorite ? "text-amber-400" : "text-[var(--color-text-dim)]/60 hover:text-white"
          }`}
        >
          <Star className="size-3.5" fill={isFavorite ? "currentColor" : "none"} />
        </button>
        <button
          type="button"
          aria-label={`${expanded ? "Hide" : "Show"} ${model.name} overrides`}
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="grid size-7 shrink-0 place-items-center rounded-md text-[var(--color-text-dim)] transition-colors hover:bg-white/[0.06] hover:text-white"
        >
          <ChevronDown className={`size-4 transition-transform ${expanded ? "rotate-180" : ""}`} />
        </button>
      </div>

      {expanded && (
        <div className="border-t border-[var(--color-border)] bg-black/20 px-5 py-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <p className="text-[12.5px] text-[var(--color-text-dim)]">
              Values left alone follow the global defaults.
            </p>
            {hasAnyCustom && (
              <button type="button" onClick={() => clearModelOverride(model.id)} className={settingsButtonClass}>
                Reset overrides
              </button>
            )}
          </div>
          <div className="grid gap-6 md:grid-cols-2 2xl:grid-cols-3">
            {SAMPLING_CONTROLS.map((control) => {
              const value = resolved[control.key];
              return (
                <SliderControl
                  key={control.key}
                  label={control.overrideLabel ?? control.label}
                  description={`Global ${control.format(value).toLowerCase()}`}
                  value={value}
                  onChange={(next) => updateSampling(control.key, next)}
                  min={control.min}
                  max={control.max}
                  step={control.step}
                  formatValue={control.format}
                />
              );
            })}
          </div>
          <div className="mt-6">
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-[13px] font-medium text-white">System prompt override</p>
              <p className="text-[11.5px] text-[var(--color-text-dim)]">
                Replaces the Chat defaults prompt for this model.
              </p>
            </div>
            <textarea
              value={override?.systemPrompt ?? ""}
              onChange={(e) => update({ systemPrompt: e.target.value || undefined })}
              rows={4}
              spellCheck={false}
              placeholder={
                resolved.systemPrompt
                  ? "Leave empty to use the Chat defaults prompt"
                  : "No prompt set in Chat defaults"
              }
              className={`${settingsTextareaClass} max-w-[980px]`}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function StopSequencesInput({
  value,
  onChange,
}: {
  value: string[];
  onChange: (s: string[]) => void;
}) {
  const [draft, setDraft] = useState(value.join(", "));

  useEffect(() => {
    const timer = window.setTimeout(() => setDraft(value.join(", ")), 0);
    return () => window.clearTimeout(timer);
  }, [value]);

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[13px] font-medium text-white">Stop sequences</p>
        <span className="font-mono text-[11px] text-[var(--color-text-dim)]">
          {value.length} set
        </span>
      </div>
      <p className="text-[12px] leading-relaxed text-[var(--color-text-dim)]">
        Comma-separated strings that end a reply early.
      </p>
      <input
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          onChange(
            event.target.value
              .split(",")
              .map((part) => part.trim())
              .filter(Boolean),
          );
        }}
        placeholder="</answer>, END"
        className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 font-mono text-[12px] text-white outline-none transition-colors placeholder:text-[var(--color-text-dim)]/40 focus:border-[var(--color-accent)]/60"
      />
    </div>
  );
}
