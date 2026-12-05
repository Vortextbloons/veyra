import { useEffect, useRef, useMemo, useState } from "react";
import { ChevronRight, Sparkles, Wrench } from "lucide-react";
import type { AgentSession } from "@/modules/agents/agent-types";
import { AgentChatTurn } from "@/modules/agents/components/agent-chat-turn";
import { buildAgentChatTurns, reuseAgentChatTurns, type AgentChatTurnModel } from "@/modules/agents/agent-chat-turns";
import { activityTimestamp, describeToolCall, describeToolGroup } from "@/modules/agents/tool-activity";
import { ToolActivityIcon } from "@/modules/agents/components/tool-activity-icon";

type ActivityRow =
  | { kind: "turn"; id: string; turn: AgentChatTurnModel }
  | { kind: "group"; id: string; label: string; turns: AgentChatTurnModel[] };

/** Consecutive tool calls become one summary line followed by compact rows. */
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

export function AgentOutputView({
  session,
  onFollowUp,
  onRetry,
}: {
  session: AgentSession;
  onStop: (id: string) => void;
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

  const turns = useMemo(() => buildAgentChatTurns(session.events, session.model), [session.events, session.model]);
  const [projected, setProjected] = useState(() => ({ source: turns, stable: turns }));
  const stableTurns = projected.source === turns ? projected.stable : reuseAgentChatTurns(turns, projected.stable);
  if (projected.source !== turns) setProjected({ source: turns, stable: stableTurns });
  const hasAssistantAfterLastPrompt = turns.at(-1)?.role === "assistant";
  const showWorkingTurn = isRunning && !hasAssistantAfterLastPrompt;
  const lastTurnId = stableTurns.at(-1)?.id;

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
        <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-3 px-5 pb-8 pt-6">
          {collectActivityRows(stableTurns).map((row) => {
            if (row.kind === "group") {
              return (
                <div key={row.id} className="flex flex-col gap-0.5">
                  <div className="flex min-h-6 items-center gap-2 text-[11.5px] text-[var(--color-text-dim)]/80">
                    <Wrench className="size-3.5 shrink-0" />
                    <span className="truncate">{row.label}</span>
                  </div>
                  {row.turns.map((turn) => (
                    <AgentActivityCard key={turn.id} turn={turn} />
                  ))}
                </div>
              );
            }
            return (
              <div key={row.id}>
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

export function AgentActivityCard({ turn }: { turn: AgentChatTurnModel }) {
  const isTool = turn.kind === "tool";
  const isFailed = turn.toolStatus === "failed";
  const iconClass = `size-3.5 shrink-0 ${isFailed ? "text-red-300/80" : "opacity-70"}`;
  const label = isTool
    ? describeToolCall(turn.title, turn.toolArgs, turn.content)
    : turn.title ?? "Step";
  const timestamp = activityTimestamp(turn.at);

  return (
    <details className="group/activity min-w-0 text-[var(--color-text-dim)]">
      <summary className="flex min-h-6 cursor-pointer list-none items-center gap-2 rounded text-[12px] transition-colors hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30 [&::-webkit-details-marker]:hidden">
        {isTool ? <ToolActivityIcon title={turn.title} className={iconClass} /> : <Sparkles className={iconClass} />}
        <span className="min-w-0 flex-1 truncate">{label}</span>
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
      {turn.content && (
        <pre className="mb-1 mt-1 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 font-mono text-[11.5px] leading-relaxed text-[var(--color-text-dim)]">
          {turn.content}
        </pre>
      )}
    </details>
  );
}
