import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";

const sources = resolve("src-tauri/src/agents");
const runtime = resolve("src-tauri/resources/pi");
const root = join(runtime, "node_modules/@earendil-works/pi-coding-agent");
const node = join(runtime, process.platform === "win32" ? "node.exe" : "node");

it.skipIf(!existsSync(node) || !existsSync(join(root, "dist/main.js"))).each([
  ["Veyra defaults plus custom instructions", "You are Veyra.\n\nUse compact answers."],
  ["custom instructions only", "Use compact answers."],
  ["an empty system prompt", ""],
])(
  "loads Pi before launch and sends %s to the provider",
  async (_mode, systemPrompt) => {
    const directory = await mkdtemp(join(tmpdir(), "veyra-preload-"));
    const cwd = join(directory, "workspace");
    const requests: { auth?: string; body: string }[] = [];
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      requests.push({ auth: request.headers.authorization, body });
      const event = (delta: object, finish_reason: string | null) =>
        `data: ${JSON.stringify({
          id: "mock", object: "chat.completion.chunk", created: 0, model: "fixture",
          choices: [{ index: 0, delta, finish_reason }],
        })}\n\n`;
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end(event({ content: "Hello" }, null) + event({}, "stop") + "data: [DONE]\n\n");
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const { port } = server.address() as AddressInfo;
      await mkdir(cwd);
      await writeFile(join(cwd, "AGENTS.md"), "Fixture workspace instructions");
      await writeFile(join(directory, "models.json"), JSON.stringify({
        providers: {
          fixture: {
            api: "openai-completions",
            apiKey: "$VEYRA_PI_API_KEY",
            baseUrl: `http://127.0.0.1:${port}/v1`,
            models: [{ id: "fixture" }],
          },
        },
      }));
      const script = await readFile(join(sources, "pi-preload.mjs"), "utf8");
      const child = spawn(node, ["--input-type=module", "-e", script], {
        cwd: directory,
        env: { ...process.env, PI_CODING_AGENT_DIR: directory, PI_SKIP_VERSION_CHECK: "1", VEYRA_PI_ROOT: root },
        windowsHide: true,
      });
      const closed = once(child, "close");
      const lines = createInterface({ input: child.stdout });
      const timeout = AbortSignal.timeout(10_000);
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", (text: string) => { stderr += text; });
      timeout.addEventListener("abort", () => child.kill(), { once: true });
      try {
        const sessionId = "ad1d2054-1261-4d47-9970-359ad6cb14ce";
        let text = "";
        let streamEnded = false;
        let activeSessionId: string | undefined;
        for await (const line of lines) {
          const event = JSON.parse(line);
          if (event.type === "veyra_preloaded") {
            expect(requests).toHaveLength(0);
            // The workspace is selected after module import.
            const args = ["--mode", "rpc", "--no-session", "--session-id", sessionId, "--thinking", "off",
              "--no-extensions", "--no-context-files", "--extension", join(sources, "chat-tools.mjs"),
              "--tools", "read", "--provider", "fixture", "--model", "fixture"];
            const env = { VEYRA_PI_API_KEY: "fixture-key", VEYRA_CHAT_TOOLS: "[]", VEYRA_SYSTEM_PROMPT: systemPrompt };
            const frame = Buffer.from(JSON.stringify({ args, cwd, env }));
            const header = Buffer.alloc(4);
            header.writeUInt32LE(frame.length);
            // Write the prompt with the frame to catch any bootstrap read-ahead.
            const commands = [{ type: "get_state" }, { type: "prompt", message: "Say hello." }];
            const rpc = Buffer.from(commands.map((command) => JSON.stringify(command) + "\n").join(""));
            child.stdin.write(Buffer.concat([header, frame, rpc]));
          }
          if (event.type === "response" && event.command === "get_state") {
            activeSessionId = event.data.sessionId;
          }
          if (event.assistantMessageEvent?.type === "text_delta") text += event.assistantMessageEvent.delta;
          if (event.type === "agent_end") {
            streamEnded = true;
            break;
          }
        }
        expect(streamEnded, stderr).toBe(true);
        expect(activeSessionId).toBe(sessionId);
        expect(text).toBe("Hello");
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({ auth: "Bearer fixture-key" });
        const body = JSON.parse(requests[0].body);
        const systemMessages = body.messages.filter((message: { role: string }) =>
          message.role === "system" || message.role === "developer");
        expect(systemMessages.map((message: { content: string }) => message.content).join("")).toBe(systemPrompt);
        expect(requests[0].body).not.toContain("Fixture workspace instructions");
        expect(body.messages).toContainEqual(expect.objectContaining({
          role: "user", content: [{ type: "text", text: "Say hello." }],
        }));
        expect(body.tools).toContainEqual(expect.objectContaining({ function: expect.objectContaining({ name: "read" }) }));
      } finally {
        lines.close();
        child.kill();
        await closed;
      }
    } finally {
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  15_000,
);
