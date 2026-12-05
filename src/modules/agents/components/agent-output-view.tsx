import { memo, useEffect, useRef, useMemo, useState } from "react";
import { ChevronRight, Sparkles, Wrench } from "lucide-react";
import type { AgentSession } from "@/modules/agents/agent-types";
import { AgentChatTurn } from "@/modules/agents/components/agent-chat-turn";
import { formatTokensPerSecond } from "@/lib/performance";
import { createAgentTranscriptProjection, type AgentChatTurnModel } from "@/modules/agents/agent-chat-turns";
import { activityTimestamp, describeToolCall, describeToolGroup } from "@/modules/agents/tool-activity";
import { ToolActivityIcon } from "@/modules/agents/components/tool-activity-icon";
import { useExtensionsStore } from "@/modules/extensions/extensions-store";

type ActivityRow =
  | { kind: "turn"; id: string; turn: AgentChatTurnModel }
  | { kind: "group"; id: string; label: string; turns: AgentChatTurnModel[] };

/** Consecutive tool calls share a collapsible activity summary. */
function collectActivityRows(turns: AgentChatTurnModel[]): ActivityRow[] {
  const rows: ActivityRow[] = [];
  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index];
    if (turn.kind !== "tool") {
      rows.push({ kind: "turn", id: turn.id, turn });
      continue;
    }
    const run = [turn];
    while (index + 1 < turns.length && turns[index + 1].kind === "tool") {
      index += 1;
      run.push(turns[index]);
    }
    if (run.length > 1) {
      rows.push({
        kind: "group",
        id: `${run[0].id}:tool-group`,
        label: describeToolGroup(run),
        turns: run,
      });
    } else {
      rows.push({ kind: "turn", id: turn.id, turn });
    }
  }
  return rows;
}

function createActivityRowsSelector() {
  let previousTurns: AgentChatTurnModel[] = [];
  let rows: ActivityRow[] = [];
  return (turns: AgentChatTurnModel[]) => {
    if (turns === previousTurns) return rows;
    const tail = turns.at(-1);
    if (
      tail && tail.kind !== "tool" && previousTurns.at(-1)?.kind !== "tool" &&
      turns.length === previousTurns.length &&
      turns.every((turn, index) => index === turns.length - 1 || turn === previousTurns[index])
    ) {
      rows = [...rows.slice(0, -1), { kind: "turn", id: tail.id, turn: tail }];
    } else {
      rows = collectActivityRows(turns);
    }
    previousTurns = turns;
    return rows;
  };
}

export function AgentOutputView({
  session,
  onFollowUp,
  onRetry,
}: {
  session: AgentSession;
  onFollowUp?: (prompt: string) => void;
  /** Repeats a request with the Skill instructions recorded on it. */
  onRetry?: (turn: AgentChatTurnModel) => void;
}) {
  const outputRef = useRef<HTMLDivElement>(null);
  const followOutput = useRef(true);
  const isRunning = session.status === "running";

  useEffect(() => {
    const el = outputRef.current;
    if (el && followOutput.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [session.events]);

  const projectTurns = useMemo(() => createAgentTranscriptProjection(), []);
  const selectRows = useMemo(() => createActivityRowsSelector(), []);
  const turns = projectTurns(session.events, session.model);
  const hasAssistantAfterLastPrompt = turns.at(-1)?.role === "assistant";
  const showWorkingTurn = isRunning && !hasAssistantAfterLastPrompt;
  const lastTurnId = turns.at(-1)?.id;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={outputRef}
        onWheel={(e) => {
          if (e.deltaY < 0) followOutput.current = false;
        }}
        onScroll={() => {
          const el = outputRef.current;
          if (el) {
            followOutput.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }
        }}
        className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]"
      >
        <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-3 px-8 pb-8 pt-6">
          {selectRows(turns).map((row) => {
            if (row.kind === "group") {
              return <ToolActivityGroup key={row.id} label={row.label} turns={row.turns} />;
            }
            return (
              <div
                key={row.id}
                title={row.turn.averageTokensPerSecond === undefined
                  ? undefined
                  : `Average decode speed: ${formatTokensPerSecond(row.turn.averageTokensPerSecond)}`}
              >
                <AgentChatTurn
                  turn={row.turn}
                  isStreaming={isRunning && row.turn.id === lastTurnId}
                  onFollowUp={onFollowUp}
                  onRetry={onRetry}
                />
              </div>
            );
          })}

          {showWorkingTurn && (
            <AgentChatTurn
              turn={{
                id: `${session.id}:working`,
                role: "assistant",
                content: "",
                pending: true,
                model: session.model,
              }}
            />
          )}

          {turns.length === 0 && !isRunning && (
            <div className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-[13px] text-[var(--color-text-dim)]">
              This session ended without producing output.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const ToolActivityGroup = memo(function ToolActivityGroup({ label, turns }: { label: string; turns: AgentChatTurnModel[] }) {
  const [hasOpened, setHasOpened] = useState(false);
  return (
    <details onToggle={(event) => {
      if (event.currentTarget.open) setHasOpened(true);
    }} className="group/tools min-w-0 text-[var(--color-text-dim)]">
      <summary className="flex min-h-7 cursor-pointer list-none items-center gap-2 rounded text-xs transition-colors hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30 [&::-webkit-details-marker]:hidden">
        <Wrench className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
        {turns.some((turn) => turn.toolStatus === "failed") && (
          <span
            title="Contains failed tool calls"
            aria-label="Contains failed tool calls"
            className="size-1.5 shrink-0 rounded-full bg-red-400/80"
          />
        )}
        <ChevronRight className="size-3 shrink-0 opacity-50 transition-transform group-open/tools:rotate-90" aria-hidden="true" />
      </summary>
      {hasOpened && <div className="ml-1.5 mt-0.5 flex flex-col gap-0.5 border-l border-[var(--color-border)] pl-3">
        {turns.map((turn) => (
          <AgentActivityCard key={turn.id} turn={turn} />
        ))}
      </div>}
    </details>
  );
});

export const AgentActivityCard = memo(function AgentActivityCard({ turn }: { turn: AgentChatTurnModel }) {
  const [expanded, setExpanded] = useState(false);
  const isTool = turn.kind === "tool";
  const servers = useExtensionsStore((state) => isTool && turn.title?.startsWith("mcp_") ? state.mcpServers : undefined);
  const isFailed = turn.toolStatus === "failed";
  const iconClass = `size-3.5 shrink-0 ${isFailed ? "text-red-300/80" : "opacity-70"}`;
  const label = isTool
    ? describeToolCall(turn.title, turn.toolArgs, turn.content, servers)
    : turn.title ?? "Step";
  const timestamp = activityTimestamp(turn.at);

  return (
    <details onToggle={(event) => setExpanded(event.currentTarget.open)} className="group/activity min-w-0 text-[var(--color-text-dim)]">
      <summary className="flex min-h-6 cursor-pointer list-none items-center gap-2 rounded text-[12px] transition-colors hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30 [&::-webkit-details-marker]:hidden">
        {isTool ? <ToolActivityIcon title={turn.title} className={iconClass} /> : <Sparkles className={iconClass} />}
        <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
        {isFailed && (
          <span
            title="Tool failed"
            aria-label="Tool failed"
            className="size-1.5 shrink-0 rounded-full bg-red-400/80"
          />
        )}
        {timestamp && <time className="shrink-0 text-[11px] opacity-60">{timestamp}</time>}
        <ChevronRight className="size-3 shrink-0 opacity-50 transition-transform group-open/activity:rotate-90" />
      </summary>
      {expanded && turn.content && (
        <pre className="mb-1 mt-1 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 font-mono text-[11.5px] leading-relaxed text-[var(--color-text-dim)]">
          {turn.content}
        </pre>
      )}
    </details>
  );
});
