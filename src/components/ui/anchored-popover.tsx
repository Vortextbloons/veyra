/* eslint-disable react-refresh/only-export-components */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  placePopoverAbove,
  type PopoverPlacement,
} from "@/modules/permissions/components/popover-placement";

type AnchorOptions = {
  width?: number;
  gap?: number;
  pad?: number;
};

/**
 * Measures a composer popover against the trigger and the viewport.
 *
 * The surface is portalled, so relative positioning inside the composer cannot
 * keep it on screen. Placement is recomputed when it opens and whenever the
 * window resizes.
 */
export function useAnchoredPopover(
  triggerRef: RefObject<HTMLElement | null>,
  open: boolean,
  { width = 300, gap, pad }: AnchorOptions = {},
): PopoverPlacement | null {
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    setPlacement(placePopoverAbove(
      { right: rect.right, top: rect.top },
      { width: window.innerWidth, height: window.innerHeight },
      width,
      gap,
      pad,
    ));
  }, [triggerRef, width, gap, pad]);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, place]);

  return open ? placement : null;
}

type ComposerPopoverProps = {
  triggerRef: RefObject<HTMLElement | null>;
  open: boolean;
  onDismiss: () => void;
  label: string;
  width?: number;
  gap?: number;
  pad?: number;
  className?: string;
  children: ReactNode;
};

/**
 * Shared portal surface for composer popovers: viewport placement, outside
 * click and Escape dismissal, and a short fade-in once it has been measured.
 */
export function ComposerPopover({
  triggerRef,
  open,
  onDismiss,
  label,
  width,
  gap,
  pad,
  className = "",
  children,
}: ComposerPopoverProps) {
  const placement = useAnchoredPopover(triggerRef, open, { width, gap, pad });
  if (!open || !placement) return null;
  return (
    <PopoverSurface
      placement={placement}
      triggerRef={triggerRef}
      onDismiss={onDismiss}
      label={label}
      className={className}
    >
      {children}
    </PopoverSurface>
  );
}

function PopoverSurface({
  placement,
  triggerRef,
  onDismiss,
  label,
  className,
  children,
}: {
  placement: PopoverPlacement;
  triggerRef: RefObject<HTMLElement | null>;
  onDismiss: () => void;
  label: string;
  className: string;
  children: ReactNode;
}) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setReady(true));
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || surfaceRef.current?.contains(target)) return;
      onDismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onDismiss();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onDismiss, triggerRef]);

  return createPortal(
    <div
      ref={surfaceRef}
      role="dialog"
      aria-label={label}
      style={{
        position: "fixed",
        left: placement.left,
        bottom: placement.bottom,
        width: placement.width,
        maxHeight: placement.maxHeight,
      }}
      className={`z-50 overflow-y-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] shadow-xl shadow-black/40 scrollbar-thin transition-opacity duration-150 ${ready ? "opacity-100" : "pointer-events-none opacity-0"} ${className}`}
    >
      {children}
    </div>,
    document.body,
  );
}
