import { createElement, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/**
 * Shared atoms for the compact model/provider pickers in the chat header.
 * The panels stay anchored to their trigger; option content is supplied by the
 * caller so each picker keeps its own metadata and actions.
 */

export function SelectorTrigger({
  label,
  badge,
  open,
  onClick,
  title,
  className = "",
  labelClassName = "max-w-[160px]",
}: {
  label: string;
  badge?: ReactNode;
  open: boolean;
  onClick: () => void;
  title?: string;
  className?: string;
  labelClassName?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-haspopup="listbox"
      aria-expanded={open}
      onClick={onClick}
      className={`flex h-8 items-center gap-2 rounded-md border px-2.5 text-[12px] transition-colors ${
        open
          ? "border-[var(--color-border-strong)] bg-white/[0.04] text-white"
          : "border-[var(--color-border)] bg-[var(--color-panel)] text-white hover:border-[var(--color-border-strong)]"
      } ${className}`}
    >
      <span className={`truncate font-medium ${labelClassName}`}>{label}</span>
      {badge}
      <ChevronDown
        className={`size-3 shrink-0 text-[var(--color-text-dim)] transition-transform ${
          open ? "rotate-180" : ""
        }`}
      />
    </button>
  );
}

export function SelectorPanel({
  children,
  className = "w-64",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      role="listbox"
      className={`absolute bottom-full left-0 z-50 mb-1.5 overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] shadow-xl shadow-black/40 ${className}`}
    >
      {children}
    </div>
  );
}

export function SelectorLabel({
  children,
  size = "sm",
}: {
  children: ReactNode;
  size?: "sm" | "md";
}) {
  return (
    <div
      className={`px-2 font-medium uppercase tracking-wider text-[var(--color-text-dim)] ${
        size === "md" ? "py-1.5 text-[10.5px]" : "pb-1 pt-1.5 text-[10px]"
      }`}
    >
      {children}
    </div>
  );
}

export function SelectorRow({
  active,
  onClick,
  children,
  trailing,
  as = "button",
  title,
  className = "",
  onKeyDown,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  trailing?: ReactNode;
  /** Provider options are buttons; model rows also support keyboard activation. */
  as?: "button" | "div";
  title?: string;
  className?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const classes = `flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${
    active ? "bg-[var(--color-accent-soft)]" : "hover:bg-white/[0.04]"
  } ${className}`;
  const content = (
    <>
      <div className="min-w-0 flex-1">{children}</div>
      {trailing}
    </>
  );

  if (as === "button") {
    return (
      <button
        type="button"
        role="option"
        aria-selected={active}
        title={title}
        onClick={onClick}
        className={classes}
      >
        {content}
      </button>
    );
  }

  return createElement(
    "div",
    {
      role: "option",
      tabIndex: 0,
      "aria-selected": active,
      title,
      onClick,
      onKeyDown,
      className: classes,
    },
    content,
  );
}
