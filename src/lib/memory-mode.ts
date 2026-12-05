/**
 * The three memory behaviors exposed in Privacy & data, expressed in terms of
 * the two existing persisted flags. Deriving the mode keeps existing users'
 * choices intact: recall comes from the encrypted memory switch and automatic
 * collection from the background-jobs setting.
 */
export type MemoryMode = "off" | "recall" | "auto";

export function getMemoryMode(enabled: boolean, backgroundJobsEnabled: boolean): MemoryMode {
  if (!enabled) return "off";
  return backgroundJobsEnabled ? "auto" : "recall";
}
