import { useRef, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import type { ProviderInfo } from "@/modules/chat/chat-types";
import { providerSupportsStartServer } from "@/lib/providers";
import type { ProviderConnectionPhase } from "@/stores/provider-store";
import { useClickOutside } from "@/hooks/use-click-outside";
import { SelectorLabel, SelectorPanel, SelectorRow, SelectorTrigger } from "./ui/selector";

type ProviderSelectorProps = {
  value: string;
  providers?: ProviderInfo[];
  onChange?: (id: string) => void;
  connectionPhase?: ProviderConnectionPhase;
  onReconnect?: (providerId: string) => void;
  onStartServer?: (providerId: string) => void;
};

export function ProviderSelector({
  value,
  providers = [],
  onChange,
  connectionPhase = "idle",
  onReconnect,
  onStartServer,
}: ProviderSelectorProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const current = providers.find((p) => p.id === value) ?? null;
  const connecting = connectionPhase === "connecting";
  const showActions =
    current?.status === "disconnected" &&
    (onReconnect || (onStartServer && providerSupportsStartServer(current.id)));

  useClickOutside(ref, open, () => setOpen(false));

  return (
    <div ref={ref} className="relative">
      <SelectorTrigger
        label={current?.name ?? "Provider"}
        labelClassName="max-w-[140px]"
        open={open}
        onClick={() => setOpen((v) => !v)}
        badge={
          current ? (
            <span
              className={`size-1.5 shrink-0 rounded-full ${
                connecting
                  ? "animate-pulse bg-amber-400"
                  : current.status === "connected"
                    ? "bg-emerald-400"
                    : "bg-red-400"
              }`}
            />
          ) : undefined
        }
      />

      {open && (
        <SelectorPanel className="w-64">
          <SelectorLabel size="md">Provider</SelectorLabel>
          <div className="space-y-0.5 p-1">
            {providers.map((p) => {
              const active = p.id === value;
              return (
                <SelectorRow
                  key={p.id}
                  active={active}
                  onClick={() => {
                    onChange?.(p.id);
                    setOpen(false);
                  }}
                  trailing={
                    active ? (
                      <Check className="size-3.5 shrink-0 text-[var(--color-accent)]" />
                    ) : undefined
                  }
                >
                  <div
                    className={`truncate text-[12.5px] font-medium ${
                      active ? "text-white" : "text-[var(--color-text)]"
                    }`}
                  >
                    {p.name}
                  </div>
                  <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--color-text-dim)]">
                    <span
                      className={`size-1.5 rounded-full ${
                        p.status === "connected" ? "bg-emerald-400" : "bg-red-400"
                      }`}
                    />
                    <span>{p.status === "connected" ? "Connected" : "Disconnected"}</span>
                  </div>
                </SelectorRow>
              );
            })}
          </div>

          {showActions && current && (
            <div className="border-t border-[var(--color-border)] p-2">
              <p className="mb-2 px-1 text-[10.5px] leading-snug text-[var(--color-text-dim)]">
                {current.id === "lm-studio"
                  ? "Start the local server or retry if LM Studio is already open."
                  : "Retry when the provider is ready."}
              </p>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={connecting}
                  onClick={(e) => {
                    e.stopPropagation();
                    onReconnect?.(current.id);
                  }}
                  className="flex flex-1 items-center justify-center gap-1 rounded-md border border-[var(--color-border)] bg-white/[0.03] py-1.5 text-[11px] font-medium text-white hover:bg-white/[0.06] disabled:opacity-50"
                >
                  {connecting && <Loader2 className="size-3 animate-spin" />}
                  Retry
                </button>
                {providerSupportsStartServer(current.id) && onStartServer && (
                  <button
                    type="button"
                    disabled={connecting}
                    onClick={(e) => {
                      e.stopPropagation();
                      onStartServer(current.id);
                    }}
                    className="flex flex-1 items-center justify-center gap-1 rounded-md bg-[var(--color-accent)] py-1.5 text-[11px] font-medium text-white hover:brightness-110 disabled:opacity-50"
                  >
                    {connecting && <Loader2 className="size-3 animate-spin" />}
                    Start
                  </button>
                )}
              </div>
            </div>
          )}
        </SelectorPanel>
      )}
    </div>
  );
}
