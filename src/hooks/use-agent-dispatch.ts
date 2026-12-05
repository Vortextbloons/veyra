import { useCallback, useEffect, useMemo } from "react";
import { useAgentStore } from "@/modules/agents/agent-store";
import type { AgentSession } from "@/modules/agents/agent-types";
import { shallow } from "zustand/shallow";
import { useShallow } from "zustand/react/shallow";

import { useProjectStore } from "@/modules/projects/project-store";

function createSessionSummarySelector() {
  let previous: Pick<AgentSession, "id" | "sourceConversationId" | "projectId" | "title" | "status" | "startedAt" | "endedAt">[] = [];
  let previousSessions: AgentSession[] | undefined;
  return (state: ReturnType<typeof useAgentStore.getState>) => {
    if (state.sessions === previousSessions) return previous;
    previous = state.sessions.map(({ id, sourceConversationId, projectId, title, status, startedAt, endedAt }, index) => {
      const summary = { id, sourceConversationId, projectId, title, status, startedAt, endedAt };
      return shallow(summary, previous[index]) ? previous[index] : summary;
    });
    previousSessions = state.sessions;
    return previous;
  };
}

export function useAgentDispatch() {
  const projectId = useProjectStore((state) => state.activeProjectId) ?? undefined;
  const selectSessionSummaries = useMemo(() => createSessionSummarySelector(), []);
  const agentSessions = useAgentStore(useShallow(selectSessionSummaries));
  const activeAgentSessionId = useAgentStore((state) => state.activeSessionId);
  const agentRuntimeAvailable = useAgentStore((state) => state.runtimeAvailable);
  const agentProjectPath = useAgentStore((state) => state.projectPath);
  const setAgentProjectPath = useAgentStore((state) => state.setProjectPath);
  const setActiveAgentSessionId = useAgentStore((state) => state.setActiveSessionId);
  const checkAgentRuntime = useAgentStore((state) => state.checkRuntime);
  const loadAgentProjectSessions = useAgentStore((state) => state.loadProjectSessions);
  const newAgentSession = useAgentStore((state) => state.newSession);
  const stopAgentSession = useAgentStore((state) => state.stopSession);
  const deleteAgentSession = useAgentStore((state) => state.deleteSession);

  useEffect(() => {
    if (agentRuntimeAvailable == null) {
      void checkAgentRuntime();
    }
  }, [agentRuntimeAvailable, checkAgentRuntime]);

  useEffect(() => {
    void loadAgentProjectSessions(agentProjectPath);
  }, [agentProjectPath, loadAgentProjectSessions, projectId]);

  const handleAgentSessionSelect = useCallback(
    (id: string) => {
      setActiveAgentSessionId(id);
    },
    [setActiveAgentSessionId],
  );

  return {
    agentSessions,
    activeAgentSessionId,
    agentRuntimeAvailable,
    agentProjectPath,
    setAgentProjectPath,
    setActiveAgentSessionId,
    checkAgentRuntime,
    loadAgentProjectSessions,
    newAgentSession,
    stopAgentSession,
    deleteAgentSession,
    handleAgentSessionSelect,
  };
}
