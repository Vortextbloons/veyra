import { useCallback, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Wrench, X } from "lucide-react";
import type { ContextBreakdown, ContextStats } from "@/modules/chat/chat-types";
import { CONTEXT_BLOCK_ACCENTS } from "@/modules/chat/chat-types";
import { formatTokenCount } from "@/lib/format-tokens";
import { formatTokensPerSecond } from "@/lib/performance";
import { DialogSurface } from "@/components/dialog-surface";
import { useAnchoredPopover } from "@/components/ui/anchored-popover";
import { useLiveDecodeSpeed } from "@/modules/agents/live-decode-speed";
import { useAgentStore } from "@/modules/agents/agent-store";
import { hasRunningTool } from "@/modules/agents/tool-activity";
import { ContextBreakdownPanel } from "@/modules/chat/components/context-breakdown";

const POPOVER_WIDTH = 228;
const DIAL_MAX_TPS = 200;

/** Prompt tokens currently sent to the model (system blocks + included messages). */
function getBreakdownInputTokens(breakdown: ContextBreakdown): number {
  const includedMessageTokens = breakdown.messageBlocks
    .filter((block) => !block.dropped)
    .reduce((sum, block) => sum + block.tokenCount, 0);
  return breakdown.totalSystemTokens + includedMessageTokens;
}

function tokenLength(tokens: number, contextLimit: number, circumference: number): number {
  if (tokens <= 0 || contextLimit <= 0) return 0;
  return Math.min(circumference, (tokens / contextLimit) * circumference);
}

function getRoundedPercent(breakdown?: ContextBreakdown, fallbackPercent = 0): number {
  if (!breakdown || breakdown.contextLimit <= 0) {
    return Math.round(Math.max(0, fallbackPercent));
  }
  return Math.round((getBreakdownInputTokens(breakdown) / breakdown.contextLimit) * 100);
}

function getSegments(
  breakdown: ContextBreakdown,
  circumference: number,
): { color: string; length: number }[] {
  const segments: { color: string; length: number }[] = [];
  const blocks = [
    ...breakdown.systemBlocks,
    ...breakdown.messageBlocks.filter((block) => !block.dropped),
  ];

  let remaining = circumference;
  for (const block of blocks) {
    if (remaining <= 0.01) break;
    const length = tokenLength(block.tokenCount, breakdown.contextLimit, circumference);
    if (length <= 0) continue;
    const capped = Math.min(remaining, length);
    segments.push({ color: CONTEXT_BLOCK_ACCENTS[block.category], length: capped });
    remaining -= capped;
  }

  return segments;
}

const INPUT_COLOR = "#22d3ee";
const OUTPUT_COLOR = "#f472b6";

function usageSegments(percent: number, usage?: ContextStats): { color: string; length: number }[] {
  const input = Math.max(0, usage?.inputTokens ?? 0);
  const output = Math.max(0, usage?.outputTokens ?? 0);
  const used = Math.min(100, Math.max(0, percent));
  if (input + output === 0) return [{ color: "var(--color-accent)", length: used }];
  return [
    { color: INPUT_COLOR, length: used * input / (input + output) },
    { color: OUTPUT_COLOR, length: used * output / (input + output) },
  ];
}

function percentTextClass(percent: number): string {
  if (percent >= 100) return "text-red-300";
  if (percent >= 85) return "text-amber-300";
  return "text-white";
}

function ContextMeterRing({ percent, breakdown, usage }: { percent: number; breakdown?: ContextBreakdown; usage?: ContextStats }) {
  const size = 28;
  const radius = 12;
  const circumference = 2 * Math.PI * radius;
  const displayPercent = getRoundedPercent(breakdown, percent);
  const segments = useMemo(() => breakdown ? getSegments(breakdown, circumference)
    : usageSegments(displayPercent, usage).map((segment) => ({ ...segment, length: segment.length / 100 * circumference })),
  [breakdown, circumference, displayPercent, usage]);
  return (
    <span className="relative grid size-7 place-items-center">
      <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
        <circle cx="14" cy="14" r={radius} fill="none" stroke="var(--color-border)" strokeWidth="3.5" />
        {segments.map((segment, index) => {
          const start = segments.slice(0, index).reduce((sum, item) => sum + item.length, 0);
          return <circle key={index} cx="14" cy="14" r={radius} fill="none" stroke={segment.color} strokeWidth="3.5" strokeDasharray={`${segment.length} ${circumference}`} strokeDashoffset={-start} />;
        })}
      </svg>
      <span className={`absolute inset-0 flex items-center justify-center text-[7.5px] font-semibold tabular-nums ${percentTextClass(displayPercent)}`}>{displayPercent}%</span>
    </span>
  );
}

function ContextMeterBar({
  percent,
  breakdown,
  reservedPercent = 0,
  usage,
}: {
  percent: number;
  breakdown?: ContextBreakdown;
  reservedPercent?: number;
  usage?: ContextStats;
}) {
  const used = Math.max(0, Math.min(100, getRoundedPercent(breakdown, percent)));
  const reserved = Math.max(0, Math.min(100 - used, reservedPercent));
  const segments = useMemo(() => breakdown ? getSegments(breakdown, 100) : usageSegments(used, usage), [breakdown, used, usage]);
  return (
    <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]" aria-hidden="true">
      {segments.map((segment, index) => (
        <span key={index} style={{ width: `${segment.length}%`, background: segment.color }} />
      ))}
      <span style={{ width: `${reserved}%` }} className="bg-white/20" />
    </div>
  );
}

function ContextMeterDetails({
  stats,
  className = "",
}: {
  stats?: ContextStats;
  className?: string;
}) {
  if (!stats) {
    return (
      <p className={`text-center text-[11.5px] text-[var(--color-text-dim)] ${className}`}>
        No messages yet
      </p>
    );
  }

  const {
    estimatedTokens,
    contextLimit,
    includedMessages,
    droppedMessages,
    reservedOutputTokens,
    includedLabel = "messages",
  } = stats;
  const includedText =
    includedLabel === "messages"
      ? `${includedMessages} message${includedMessages !== 1 ? "s" : ""}`
      : `${includedMessages} ${includedLabel}`;

  return (
    <div className={`space-y-1 text-center ${className}`}>
      <p className="text-[12px] text-[var(--color-text-dim)]">
        <span className="font-medium tabular-nums text-[var(--color-text)]">
          {formatTokenCount(estimatedTokens)}
        </span>
        {" / "}
        <span className="tabular-nums">{formatTokenCount(contextLimit)} tokens</span>
      </p>
      <p className="text-[10.5px] text-[var(--color-text-dim)]">
        {includedText} · {formatTokenCount(reservedOutputTokens)} reserved
      </p>
      {droppedMessages > 0 && (
        <p className="text-[10.5px] text-amber-400">
          {droppedMessages} message{droppedMessages !== 1 ? "s" : ""} dropped
        </p>
      )}

    </div>
  );
}

function DecodeSpeedometer({ sessionId }: { sessionId?: string }) {
  const liveRate = useLiveDecodeSpeed((state) => sessionId ? state[sessionId] ?? 0 : 0);
  const toolRunning = useAgentStore((state) => hasRunningTool(state.sessions.find((session) => session.id === sessionId)));
  const rate = Math.round(liveRate);
  const sweep = Math.min(rate, DIAL_MAX_TPS) / DIAL_MAX_TPS * 180;
  if (toolRunning) {
    return (
      <div className="mx-auto flex h-16 flex-col items-center justify-center gap-1.5 text-[var(--color-text)]">
        <Wrench className="size-4 text-[var(--color-accent)]" aria-hidden="true" />
        <span className="text-sm font-semibold">Running tool</span>
      </div>
    );
  }
  return (
    <div className="relative mx-auto h-16 w-32 overflow-hidden text-center">
      <div
        aria-hidden="true"
        className="absolute left-0 top-0 size-32 rounded-full"
        style={{
          background: `conic-gradient(from 270deg, var(--color-accent) 0deg ${sweep}deg, var(--color-border-strong) ${sweep}deg 180deg, transparent 180deg)`,
          maskImage: "radial-gradient(closest-side, transparent calc(100% - 5px), black calc(100% - 5px))",
        }}
      />
      <div className="absolute inset-x-0 bottom-0">
        <div className="text-base font-semibold tabular-nums text-[var(--color-text)]">
          {rate > 0 ? "≈" : ""}{rate} tok/s
        </div>
        <div className="text-[10px] text-[var(--color-text-dim)]">Current decode speed</div>
      </div>
    </div>
  );
}

export function ContextMeterButton({
  stats,
  breakdown,
  sessionId,
}: {
  stats?: ContextStats;
  breakdown?: ContextBreakdown;
  sessionId?: string;
}) {
  const percent = getRoundedPercent(breakdown, stats?.percentUsed ?? 0);
  const limit = breakdown?.contextLimit ?? stats?.contextLimit ?? 0;
  const usedTokens = breakdown ? getBreakdownInputTokens(breakdown) : stats?.estimatedTokens ?? 0;
  const reservedTokens = breakdown?.reservedOutputTokens ?? stats?.reservedOutputTokens ?? 0;
  const remainingTokens = Math.max(0, limit - usedTokens - reservedTokens);
  const reservedPercent = limit > 0 ? reservedTokens / limit * 100 : 0;
  const tooltipId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const closeDialog = useCallback(() => setDialogOpen(false), []);
  const summaryPlacement = useAnchoredPopover(triggerRef, summaryOpen && !dialogOpen, { width: POPOVER_WIDTH });

  const usageRows = [
    { label: "Used context", value: usedTokens },
    { label: "Reserved for next reply", value: reservedTokens },
    { label: "Remaining after reserve", value: remainingTokens },
  ];
  const modelRows = [
    { label: "Input (includes cache)", value: stats?.inputTokens },
    { label: "Cache read", value: stats?.cacheReadTokens },
    { label: "Cache write", value: stats?.cacheWriteTokens },
    { label: "Output", value: stats?.outputTokens },
  ].filter(({ label, value }) => !label.startsWith("Cache") || value !== undefined);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Context usage, ${percent}% used. Open context details`}
        aria-haspopup="dialog"
        aria-expanded={dialogOpen}
        aria-describedby={summaryPlacement ? tooltipId : undefined}
        onClick={() => {
          setSummaryOpen(false);
          setDialogOpen(true);
        }}
        onMouseEnter={() => { if (!dialogOpen) setSummaryOpen(true); }}
        onMouseLeave={() => setSummaryOpen(false)}
        onFocus={() => { if (!dialogOpen) setSummaryOpen(true); }}
        onBlur={() => setSummaryOpen(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setSummaryOpen(false);
        }}
        className="grid size-8 place-items-center rounded-full transition-colors hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]"
      >
        <ContextMeterRing percent={percent} breakdown={breakdown} usage={stats} />
      </button>

      {summaryPlacement && createPortal(
        <div
          id={tooltipId}
          role="tooltip"
          style={{ left: summaryPlacement.left, bottom: summaryPlacement.bottom, width: summaryPlacement.width }}
          className="pointer-events-none fixed z-40 rounded-xl border border-[var(--color-border)] bg-[var(--color-panel)] px-4 pb-3 pt-4 shadow-xl shadow-black/40"
        >
          <DecodeSpeedometer sessionId={sessionId} />
          <div className="mt-3 border-t border-[var(--color-border)] pt-2">
            <div className="flex justify-between gap-2 text-[11px] tabular-nums">
              <span className="text-[var(--color-text-dim)]">Context</span>
              <span className="font-medium text-[var(--color-text)]">
                {formatTokenCount(usedTokens)} / {formatTokenCount(limit)} tokens
              </span>
            </div>
            <div className="mt-2">
              <ContextMeterBar percent={percent} breakdown={breakdown} reservedPercent={reservedPercent} usage={stats} />
            </div>
          </div>
        </div>,
        document.body,
      )}

      {dialogOpen && createPortal(
        <DialogSurface
          onClose={closeDialog}
          ariaLabel="Context details"
          panelClassName="max-h-[85vh] w-[440px] max-w-[calc(100vw-32px)] overflow-y-auto rounded-2xl border border-[var(--color-border-strong)] bg-[var(--color-panel)] shadow-2xl"
        >
          <header className="flex items-center justify-between border-b border-[var(--color-border)] px-5 py-4">
            <h2 className="text-sm font-semibold text-[var(--color-text)]">Context details</h2>
            <button type="button" onClick={closeDialog} aria-label="Close context details"
              className="grid size-8 place-items-center rounded-md text-[var(--color-text-dim)] hover:bg-white/5 hover:text-[var(--color-text)]">
              <X className="size-4" aria-hidden="true" />
            </button>
          </header>
          <div className="space-y-4 p-5">
            <section aria-label="Context window" className="space-y-3">
              <div className="flex items-baseline justify-between gap-2 tabular-nums">
                <p className="text-lg font-semibold text-[var(--color-text)]">
                  {formatTokenCount(usedTokens)}
                  <span className="ml-1 text-xs font-normal text-[var(--color-text-dim)]">/ {formatTokenCount(limit)} tokens</span>
                </p>
                <span className="text-xs text-[var(--color-text-dim)]">{percent}% used</span>
              </div>
              <ContextMeterBar percent={percent} breakdown={breakdown} reservedPercent={reservedPercent} usage={stats} />
              <dl className="space-y-1.5">
                {usageRows.map(({ label, value }) => <ContextStat key={label} label={label} value={value.toLocaleString()} />)}
              </dl>
            </section>
            <section aria-label="Latest model call" className="rounded-xl border border-[var(--color-border)] bg-white/[0.02] p-3.5">
              <h3 className="mb-2.5 text-xs font-semibold text-[var(--color-text)]">Latest model call</h3>
              <dl className="space-y-1.5">
                {modelRows.map(({ label, value }) => <ContextStat key={label} label={label} value={value?.toLocaleString() ?? "—"} />)}
              </dl>
              {(stats?.firstTokenMs !== undefined || stats?.decodeTokensPerSecond !== undefined) && (
                <dl className="mt-3 space-y-1.5 border-t border-[var(--color-border)] pt-3">
                  {stats.firstTokenMs !== undefined && <ContextStat label="First token (turn)" value={`${stats.firstTokenMs.toLocaleString()} ms`} />}
                  {stats.decodeTokensPerSecond !== undefined && <ContextStat label="Average decode speed (turn)" value={formatTokensPerSecond(stats.decodeTokensPerSecond)} />}
                </dl>
              )}
            </section>
            <ContextMeterDetails stats={stats} />
            {stats?.contextNote && <p className="text-xs text-[var(--color-text-dim)]">{stats.contextNote}</p>}
            {breakdown && (
              <details open className="border-t border-[var(--color-border)] pt-3">
                <summary className="cursor-pointer text-xs font-semibold text-[var(--color-text)]">Context breakdown</summary>
                <ContextBreakdownPanel breakdown={breakdown} />
              </details>
            )}
          </div>
        </DialogSurface>,
        document.body,
      )}
    </>
  );
}

function ContextStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-xs">
      <dt className="text-[var(--color-text-dim)]">{label}</dt>
      <dd className="text-right tabular-nums text-[var(--color-text)]">{value}</dd>
    </div>
  );
}
