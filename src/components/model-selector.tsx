import { useEffect, useMemo, useRef, useState } from "react";
import { Search, Star, Check } from "lucide-react";
import { useClickOutside } from "@/hooks/use-click-outside";
import { formatContextWindow } from "@/lib/format-tokens";
import { SelectorLabel, SelectorPanel, SelectorRow, SelectorTrigger } from "./ui/selector";

export type Model = {
  id: string;
  name: string;
  provider: string;
  contextWindow?: number;
  size?: string;
  isFavorite?: boolean;
  supportsImages?: boolean;
};

type ModelSelectorProps = {
  value: string;
  models?: Model[];
  onChange?: (id: string) => void;
  onToggleFavorite?: (id: string) => void;
};

export function ModelSelector({
  value,
  models = [],
  onChange,
  onToggleFavorite,
}: ModelSelectorProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const current = useMemo(
    () => models.find((m) => m.id === value) ?? null,
    [models, value],
  );

  useClickOutside(ref, open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => searchRef.current?.focus());
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q),
    );
  }, [models, query]);

  const favorites = filtered.filter((m) => m.isFavorite);
  const rest = filtered.filter((m) => !m.isFavorite);

  return (
    <div ref={ref} className="relative min-w-0">
      <SelectorTrigger
        label={current?.name ?? "Select model"}
        title={current?.id}
        open={open}
        onClick={() => setOpen((v) => !v)}
        badge={
          current?.contextWindow ? (
            <span className="shrink-0 rounded bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-[var(--color-text-dim)]">
              {formatContextWindow(current.contextWindow)}
            </span>
          ) : undefined
        }
      />

      {open && (
        <SelectorPanel className="w-80">
          <div className="border-b border-[var(--color-border)] p-2">
            <div className="flex items-center gap-2 rounded-md bg-[var(--color-bg)] px-2 py-1.5">
              <Search className="size-3.5 text-[var(--color-text-dim)]" />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search models…"
                className="w-full bg-transparent text-[12px] placeholder:text-[var(--color-text-dim)] focus:outline-none"
              />
            </div>
          </div>

          <div className="max-h-80 overflow-y-auto p-1">
            {filtered.length === 0 ? (
              <div className="grid place-items-center px-4 py-8 text-center">
                <p className="text-[11.5px] text-[var(--color-text-dim)]">
                  No models match "{query}"
                </p>
              </div>
            ) : (
              <>
                {favorites.length > 0 && (
                  <ModelGroup
                    label="Favorites"
                    models={favorites}
                    value={value}
                    onSelect={(id) => {
                      onChange?.(id);
                      setOpen(false);
                    }}
                    onToggleFavorite={onToggleFavorite}
                  />
                )}
                {(favorites.length > 0 && rest.length > 0) && (
                  <div className="my-1 h-px bg-[var(--color-border)]" />
                )}
                {rest.length > 0 && (
                  <ModelGroup
                    label={favorites.length > 0 ? "All models" : undefined}
                    models={rest}
                    value={value}
                    onSelect={(id) => {
                      onChange?.(id);
                      setOpen(false);
                    }}
                    onToggleFavorite={onToggleFavorite}
                  />
                )}
              </>
            )}
          </div>
        </SelectorPanel>
      )}
    </div>
  );
}

function ModelGroup({
  label,
  models,
  value,
  onSelect,
  onToggleFavorite,
}: {
  label?: string;
  models: Model[];
  value: string;
  onSelect: (id: string) => void;
  onToggleFavorite?: (id: string) => void;
}) {
  return (
    <div>
      {label && <SelectorLabel>{label}</SelectorLabel>}
      <div className="space-y-0.5">
        {models.map((m) => {
          const active = m.id === value;
          return (
            <SelectorRow
              key={m.id}
              as="div"
              title={m.id}
              active={active}
              className="group"
              onClick={() => onSelect(m.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelect(m.id);
                }
              }}
              trailing={
                <>
                  <button
                    type="button"
                    aria-label={m.isFavorite ? "Unfavorite" : "Favorite"}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleFavorite?.(m.id);
                    }}
                    className={`grid size-6 shrink-0 place-items-center rounded transition-opacity ${
                      m.isFavorite
                        ? "text-amber-400 opacity-100"
                        : "text-[var(--color-text-dim)] opacity-40 group-hover:opacity-100 group-focus-within:opacity-100"
                    } hover:bg-white/[0.06]`}
                  >
                    <Star
                      className="size-3"
                      fill={m.isFavorite ? "currentColor" : "none"}
                    />
                  </button>
                  {active && (
                    <Check className="size-3.5 shrink-0 text-[var(--color-accent)]" />
                  )}
                </>
              }
            >
              <div
                className={`truncate text-[12.5px] font-medium ${
                  active ? "text-white" : "text-[var(--color-text)]"
                }`}
              >
                {m.name}
              </div>
              <div className="flex min-w-0 items-center gap-1.5 text-[10.5px] text-[var(--color-text-dim)]">
                <span className="min-w-0 truncate">{m.provider}</span>
                {m.size && (
                  <>
                    <span className="shrink-0 opacity-50">·</span>
                    <span className="shrink-0 whitespace-nowrap font-mono">{m.size}</span>
                  </>
                )}
                {m.contextWindow && (
                  <>
                    <span className="shrink-0 opacity-50">·</span>
                    <span className="shrink-0 whitespace-nowrap font-mono">
                      {formatContextWindow(m.contextWindow)} ctx
                    </span>
                  </>
                )}
                {m.supportsImages && (
                  <>
                    <span className="shrink-0 opacity-50">·</span>
                    <span className="shrink-0 whitespace-nowrap">Vision</span>
                  </>
                )}
              </div>
            </SelectorRow>
          );
        })}
      </div>
    </div>
  );
}
