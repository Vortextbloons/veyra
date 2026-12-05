import type { ReactNode } from "react";
import { Check } from "lucide-react";

/**
 * Shared settings layout primitives.
 *
 * The settings surface is wide: content fills the window instead of sitting in
 * a narrow column, and each group is a single bordered card with rows split on
 * hairlines. Rows keep the explanation next to the control it changes so no
 * value is ever described far from its switch.
 */

export function SettingsHeader({
  title,
  description,
  actions,
}: {
  title?: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        {title && <h1 className="text-[21px] font-semibold tracking-tight text-white">{title}</h1>}
        {description && (
          <p className="mt-1 max-w-[70ch] text-[13px] leading-relaxed text-[var(--color-text-dim)]">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}

export type SettingsSectionItem = { id: string; label: string };

/**
 * In-page section tabs. The page name lives in the sticky top bar; these
 * buttons swap which section of that page is visible.
 */
export function SettingsSectionTabs({
  sections,
  activeId,
  onSelect,
  idPrefix,
  label,
}: {
  sections: SettingsSectionItem[];
  activeId: string;
  onSelect: (id: string) => void;
  idPrefix: string;
  label: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex min-w-0 items-center gap-1 overflow-x-auto pb-3 pt-4 [scrollbar-width:thin]"
    >
      {sections.map((section) => {
        const selected = section.id === activeId;
        return (
          <button
            key={section.id}
            id={`settings-tab-${idPrefix}-${section.id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`settings-panel-${idPrefix}-${section.id}`}
            onClick={() => onSelect(section.id)}
            className={`shrink-0 rounded-lg border px-3 py-1.5 text-[12.5px] transition-colors ${
              selected
                ? "border-[var(--color-accent)]/40 bg-[var(--color-accent-soft)] font-medium text-white"
                : "border-transparent text-[var(--color-text-dim)] hover:bg-white/[0.04] hover:text-white"
            }`}
          >
            {section.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * A section panel. Inactive panels stay mounted but hidden so in-progress
 * edits, expanded rows and running checks survive a tab change.
 */
export function SettingsSectionPane({
  id,
  idPrefix,
  active,
  children,
}: {
  id: string;
  idPrefix: string;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <section
      role="tabpanel"
      id={`settings-panel-${idPrefix}-${id}`}
      aria-labelledby={`settings-tab-${idPrefix}-${id}`}
      hidden={!active}
      className="min-w-0 space-y-8"
    >
      {children}
    </section>
  );
}

export function SettingsPanel({
  title,
  description,
  actions,
  children,
  className = "",
}: {
  title?: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`min-w-0 ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            {title && <h2 className="text-[14.5px] font-semibold text-white">{title}</h2>}
            {description && (
              <p className="mt-0.5 max-w-[64ch] text-[12.5px] leading-relaxed text-[var(--color-text-dim)]">
                {description}
              </p>
            )}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function SettingsCard({
  children,
  className = "",
  as: As = "div",
}: {
  children: ReactNode;
  className?: string;
  as?: "div" | "ul";
}) {
  return (
    <As
      className={`overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] ${className}`}
    >
      {children}
    </As>
  );
}

/** Divider-separated rows inside a card. */
export function SettingsRows({ children }: { children: ReactNode }) {
  return <div className="divide-y divide-[var(--color-border)]">{children}</div>;
}

export function SettingRow({
  label,
  description,
  icon,
  iconClassName = "text-[var(--color-text-dim)]",
  children,
  htmlFor,
  stack = false,
  compact = false,
  title,
  className = "",
}: {
  label: string;
  description?: string;
  icon?: ReactNode;
  iconClassName?: string;
  children: ReactNode;
  htmlFor?: string;
  /** Put the control under the text instead of beside it. */
  stack?: boolean;
  /** Tighter typography for popovers rather than full settings panes. */
  compact?: boolean;
  title?: string;
  className?: string;
}) {
  return (
    <div
      title={title}
      className={`flex ${compact ? "items-center gap-2.5 rounded-lg px-2 py-2" : "gap-4 px-5 py-4"} ${
        stack ? "flex-col" : "flex-col sm:flex-row sm:items-center sm:justify-between"
      } ${className}`}
    >
      {icon && <span className={`shrink-0 transition-colors ${iconClassName}`}>{icon}</span>}
      <div className="min-w-0 flex-1">
        <label
          htmlFor={htmlFor}
          className={`block font-medium leading-snug text-white ${compact ? "text-[12px]" : "text-[13.5px]"}`}
        >
          {label}
        </label>
        {description && (
          <p className={`mt-1 max-w-[62ch] leading-relaxed text-[var(--color-text-dim)] ${compact ? "truncate text-[10.5px]" : "text-[12.5px]"}`}>
            {description}
          </p>
        )}
      </div>
      <div className={`min-w-0 ${stack ? "" : "shrink-0"}`}>{children}</div>
    </div>
  );
}

/** Native checkbox with a custom, theme-aware face that stays keyboard accessible. */
export function SettingsCheckbox({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <label className={`group relative inline-flex shrink-0 items-center ${disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer"}`}>
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="peer sr-only"
      />
      <span
        className={`grid size-[18px] place-items-center rounded-[5px] border transition-[background-color,border-color,box-shadow] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--color-accent)]/50 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-[var(--color-panel)] ${
          checked
            ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-white"
            : "border-[var(--color-border-strong)] bg-[var(--color-bg)] text-transparent group-hover:border-[var(--color-accent)]/60"
        }`}
      >
        <Check className="size-3" strokeWidth={3} aria-hidden />
      </span>
    </label>
  );
}

export function SettingValue({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 py-1 font-mono text-[11.5px] tabular-nums text-white">
      {children}
    </span>
  );
}

export type SettingsChoiceOption<T extends string> = {
  id: T;
  label: string;
  description: string;
};

/** A row of mutually exclusive, labeled choices with a check on the selected one. */
export function SettingsChoiceCards<T extends string>({
  options,
  value,
  onChange,
  columns = 3,
  disabled = false,
}: {
  options: SettingsChoiceOption<T>[];
  value: T;
  onChange: (value: T) => void;
  columns?: 2 | 3;
  disabled?: boolean;
}) {
  return (
    <div className={`grid gap-2 p-3 ${columns === 2 ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
      {options.map((option) => {
        const selected = value === option.id;
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => onChange(option.id)}
            className={`rounded-lg border px-4 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              selected
                ? "border-[var(--color-accent)]/50 bg-[var(--color-accent)]/[0.08]"
                : "border-[var(--color-border)] bg-[var(--color-bg)]/40 hover:border-[var(--color-border-strong)]"
            }`}
          >
            <span className="flex items-center gap-2 text-[13px] font-medium text-white">
              {selected && <Check className="size-3.5 text-[var(--color-focus)]" />}
              {option.label}
            </span>
            <span className="mt-1 block text-[12px] leading-relaxed text-[var(--color-text-dim)]">
              {option.description}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export type StatusTone = "success" | "warning" | "danger" | "neutral";

const STATUS_TONES: Record<StatusTone, { pill: string; dot: string }> = {
  success: {
    pill: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300",
    dot: "bg-emerald-400",
  },
  warning: {
    pill: "border-amber-500/25 bg-amber-500/10 text-amber-200",
    dot: "animate-pulse bg-amber-400",
  },
  danger: {
    pill: "border-red-500/25 bg-red-500/10 text-red-300",
    dot: "bg-red-400",
  },
  neutral: {
    pill: "border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text-dim)]",
    dot: "bg-white/25",
  },
};

const STATUS_SIZES = {
  sm: "px-2 py-0.5 text-[10.5px]",
  md: "px-2 py-0.5 text-[11px]",
  lg: "px-3 py-1 text-[12px]",
};

export function StatusDot({ tone }: { tone: StatusTone }) {
  return <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${STATUS_TONES[tone].dot}`} />;
}

/** Compact connection/enablement badge. `label` may hold richer inline content. */
export function StatusPill({
  tone,
  label,
  size = "md",
  showDot = true,
  className = "",
}: {
  tone: StatusTone;
  label: ReactNode;
  size?: keyof typeof STATUS_SIZES;
  showDot?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border ${STATUS_SIZES[size]} ${STATUS_TONES[tone].pill} ${className}`}
    >
      {showDot && <StatusDot tone={tone} />}
      {label}
    </span>
  );
}

type CalloutTone = "info" | "warning" | "danger" | "success";

const CALLOUT_TONES: Record<CalloutTone, string> = {
  info: "border-[var(--color-border)] bg-white/[0.03] text-[var(--color-text-dim)]",
  warning: "border-amber-500/25 bg-amber-500/[0.08] text-amber-100",
  danger: "border-red-500/25 bg-red-500/[0.08] text-red-100",
  success: "border-emerald-500/25 bg-emerald-500/[0.08] text-emerald-100",
};

export function SettingsCallout({
  tone = "info",
  title,
  children,
}: {
  tone?: CalloutTone;
  title?: string;
  children: ReactNode;
}) {
  return (
    <div className={`rounded-lg border px-4 py-3 text-[12.5px] leading-relaxed ${CALLOUT_TONES[tone]}`}>
      {title && <p className="mb-0.5 font-medium">{title}</p>}
      {children}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      {icon && <div className="text-[var(--color-text-dim)]">{icon}</div>}
      <p className="text-[13.5px] font-medium text-white">{title}</p>
      {description && (
        <p className="max-w-[46ch] text-[12.5px] leading-relaxed text-[var(--color-text-dim)]">
          {description}
        </p>
      )}
      {action}
    </div>
  );
}

export const settingsInputClass =
  "w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-[13px] text-white outline-none transition-colors placeholder:text-[var(--color-text-dim)]/50 focus:border-[var(--color-accent)]/60";

export const settingsTextareaClass =
  "w-full resize-y rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3.5 py-3 font-mono text-[12.5px] leading-relaxed text-white outline-none transition-colors placeholder:text-[var(--color-text-dim)]/50 focus:border-[var(--color-accent)]/60";

export const settingsButtonClass =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--color-text-dim)] transition-colors hover:border-[var(--color-border-strong)] hover:text-white disabled:cursor-not-allowed disabled:opacity-50";

export const settingsIconButtonClass =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text-dim)] transition-colors hover:border-[var(--color-border-strong)] hover:text-white disabled:cursor-not-allowed disabled:opacity-40";

export const settingsPrimaryButtonClass =
  "inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--color-accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50";
