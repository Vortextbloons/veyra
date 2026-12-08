import type { AgentChatTurnModel } from "@/modules/agents/agent-chat-turns";
import type { AgentSession } from "@/modules/agents/agent-types";
import type { McpServerRecord } from "@/modules/extensions/extension-types";
import { resolveMcpTool } from "@/modules/extensions/mcp-tool-adapter";

export function hasRunningTool(session: Pick<AgentSession, "status" | "events"> | undefined): boolean {
  if (session?.status !== "running") return false;
  const finishedCalls = new Set<string>();
  for (let index = session.events.length - 1; index >= 0; index--) {
    const event = session.events[index];
    if (event.type === "status" && (event.title === "Message sent" || event.title === "Session started")) break;
    if (event.type !== "tool" || !event.toolStatus) continue;
    const key = event.toolCallId ?? `name:${event.title}`;
    if (event.toolStatus === "running" && !finishedCalls.has(key)) return true;
    finishedCalls.add(key);
  }
  return false;
}

function readableToolName(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_.:/-]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "Tool call";
}

function firstArg(
  args: Record<string, unknown> | undefined,
  keys: string[],
  fallback?: string,
): string | undefined {
  for (const key of keys) {
    const value = args?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return fallback;
}

/** Turns a tool name and its arguments into a short, past-tense row label. */
export function describeToolCall(
  title: string | undefined,
  args?: Record<string, unknown>,
  detail?: string,
  servers: McpServerRecord[] = [],
): string {
  const name = title?.trim();
  if (!name) return "Tool call";
  if (name.startsWith("mcp_")) {
    const resolved = resolveMcpTool(servers, name);
    const operation = resolved?.toolName ?? name
      .replace(/^mcp_(?:mcp_)?[a-f0-9]{8}(?:_[a-f0-9]{4}){3}_[a-f0-9]{12}_/i, "")
      .replace(/^mcp_+/, "");
    const label = readableToolName(operation);
    return `${label} · ${resolved?.server.name ?? "MCP"}`;
  }
  const lines = (detail ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  switch (name) {
    case "grep":
    case "find": {
      const pattern = firstArg(args, ["pattern", "query", "search", "needle"], lines[0]);
      const path = firstArg(args, ["path", "dir", "directory", "root"], lines[1]);
      if (name === "find") {
        return `Found ${pattern ?? "files"}${path ? ` in ${path}` : ""}`;
      }
      return `Searched ${pattern ?? "code"}${path ? ` in ${path}` : ""}`;
    }
    case "web_search": {
      const query = firstArg(args, ["query", "q", "search"], lines[0]);
      return query ? `Searched the web for ${query}` : "Searched the web";
    }
    case "web_open": {
      const url = firstArg(args, ["url"], lines[0]);
      return url ? `Opened ${url}` : "Opened a web source";
    }
    case "read": {
      const path = firstArg(args, ["path", "file", "filePath"], lines[0]);
      return `Read ${path ?? "file"}`;
    }
    case "ls": {
      const path = firstArg(args, ["path", "dir", "directory"], lines[0]);
      return `Listed ${path ?? "files"}`;
    }
    case "write": {
      const path = firstArg(args, ["path", "file", "filePath"], lines[0]);
      return `Wrote ${path ?? "file"}`;
    }
    case "edit": {
      const path = firstArg(args, ["path", "file", "filePath"], lines[0]);
      return `Edited ${path ?? "file"}`;
    }
    case "bash": {
      const command = firstArg(args, ["command", "cmd"], lines[0]);
      return command ? `Ran ${command}` : "Ran a command";
    }
    default:
      return readableToolName(name);
  }
}

type ToolCategory = "search" | "web" | "web-read" | "read" | "write" | "shell" | "other";

function toolCategory(title: string | undefined): ToolCategory {
  switch (title) {
    case "grep":
    case "find":
      return "search";
    case "web_search":
      return "web";
    case "web_open":
      return "web-read";
    case "read":
    case "ls":
      return "read";
    case "write":
    case "edit":
      return "write";
    case "bash":
      return "shell";
    default:
      return "other";
  }
}

function categoryPhrase(category: ToolCategory, count: number): string {
  const times = `${count} ${count === 1 ? "time" : "times"}`;
  const files = `${count} ${count === 1 ? "file" : "files"}`;
  switch (category) {
    case "search":
      return `searched code ${times}`;
    case "web":
      return `searched the web ${times}`;
    case "web-read":
      return `opened ${count} web ${count === 1 ? "source" : "sources"}`;
    case "read":
      return `read ${files}`;
    case "write":
      return `edited ${files}`;
    case "shell":
      return `ran ${count} ${count === 1 ? "command" : "commands"}`;
    default:
      return `used ${count} ${count === 1 ? "tool" : "tools"}`;
  }
}

/** "Searched code 1 time and read 2 files" for a run of consecutive tool turns. */
export function describeToolGroup(turns: AgentChatTurnModel[]): string {
  const counts = new Map<ToolCategory, number>();
  for (const turn of turns) {
    const category = toolCategory(turn.title);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  const phrases = [...counts].map(([category, count]) => categoryPhrase(category, count));
  if (phrases.length === 0) return "Used tools";
  const [first, ...rest] = phrases;
  const capitalized = first.charAt(0).toUpperCase() + first.slice(1);
  if (rest.length === 0) return capitalized;
  if (rest.length === 1) return `${capitalized} and ${rest[0]}`;
  return `${capitalized}, ${rest.slice(0, -1).join(", ")} and ${rest[rest.length - 1]}`;
}

export function activityTimestamp(at: number | undefined): string | undefined {
  if (at == null || !Number.isFinite(at)) return undefined;
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
