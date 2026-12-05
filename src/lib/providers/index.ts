import { lmStudioAdapter } from "@/lib/providers/lm-studio-adapter";
import { createOpenAiCompatibleAdapter } from "@/lib/providers/openai-compatible-adapter";
import { defaultCloudProviders, type CloudProviderConfig } from "@/lib/providers/cloud-config";
import type { ProviderAdapter, ProviderPrepareModelOptions } from "@/lib/providers/types";

let cloudProviders: CloudProviderConfig[] = defaultCloudProviders();
let cachedAdapterSource: CloudProviderConfig[] | null = null;
let cachedAdapters: ProviderAdapter[] | null = null;

export function configureCloudProviderAdapters(configs: CloudProviderConfig[]): void {
  cloudProviders = configs;
}

/**
 * Adapters are rebuilt only when the configured provider list changes, so the
 * many render-time `getProviderAdapter` calls do not recreate every adapter.
 */
function providerAdapters(): ProviderAdapter[] {
  if (cachedAdapters && cachedAdapterSource === cloudProviders) return cachedAdapters;
  cachedAdapterSource = cloudProviders;
  cachedAdapters = [lmStudioAdapter, ...cloudProviders.map(createOpenAiCompatibleAdapter)];
  return cachedAdapters;
}

export function getProviderAdapter(providerId: string): ProviderAdapter | undefined {
  return providerAdapters().find((provider) => provider.id === providerId);
}

export function getInitialProviders() {
  return providerAdapters().filter((provider) =>
    provider.id === "lm-studio" || cloudProviders.some((config) => config.id === provider.id && config.hasCredential),
  ).map((provider) => ({
    id: provider.id,
    name: provider.name,
    status: "disconnected" as const,
  }));
}

export function providerSupportsStartServer(providerId: string): boolean {
  return Boolean(getProviderAdapter(providerId)?.startServer);
}

export async function unloadAllProviderModels(providerId: string): Promise<void> {
  const adapter = getProviderAdapter(providerId);
  if (adapter?.unloadAllModels) {
    await adapter.unloadAllModels();
  }
}

export async function prepareProviderModel(
  providerId: string,
  modelId: string,
  options?: ProviderPrepareModelOptions,
): Promise<void> {
  const adapter = getProviderAdapter(providerId);
  if (adapter?.prepareModel) {
    await adapter.prepareModel(modelId, options);
  }
}
