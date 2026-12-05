import type { ProviderToolDefinition } from "@/lib/providers/types";
import { HTML_PREVIEW_TOOL_NAME } from "@/modules/chat/html-preview";
import { SEARCH_INTENTS } from "@/modules/web-search/types";

export const WEB_SEARCH_TOOL_NAME = "web_search";
// Deprecated document tool names. No longer registered; kept so stale
// references resolve while document removal lands across the codebase.
export const DOC_CREATE_TOOL_NAME = "doc_create";
export const DOC_READ_TOOL_NAME = "doc_read";
export const DOC_UPDATE_TOOL_NAME = "doc_update";
export const CODE_EXEC_TOOL_NAME = "code_execution";
export const SCRATCHPAD_TOOL_NAME = "scratchpad_write";
export const ASK_QUESTION_TOOL_NAME = "ask_question";
export const INTERACTIVE_ANSWER_TOOL_NAME = "generate_interactive_answer";
export const CREATE_ARTIFACT_TOOL_NAME = "create_artifact";
export const INLINE_EDIT_TOOL_NAME = "inline_edit";
export const USE_SKILL_TOOL_NAME = "use_skill";

export function buildProviderTools(options: {
  webSearchEnabled: boolean;
  codeExecutionEnabled: boolean;
  enhancedMode?: boolean;
  interactiveAnswersEnabled?: boolean;
  artifactsEnabled?: boolean;
}): ProviderToolDefinition[] {
  const tools: ProviderToolDefinition[] = [];

  if (options.webSearchEnabled) {
    tools.push({
      type: "function",
      function: {
        name: WEB_SEARCH_TOOL_NAME,
        description: "Search the web for current information when the answer needs up-to-date facts.",
        parameters: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "A focused search query.",
            },
            intent: {
              type: "string",
              enum: [...SEARCH_INTENTS],
              description:
                "Search intent. Adds focused verticals: code repositories, papers, news, or encyclopedia results.",
            },
          },
          required: ["query"],
          additionalProperties: false,
        },
      },
    });
  }

  if (options.codeExecutionEnabled) {
    tools.push({
      type: "function",
      function: {
        name: CODE_EXEC_TOOL_NAME,
        description:
          "Run synchronous JavaScript in an isolated local WebAssembly sandbox. Use for calculations and JSON, CSV, or text transformations. Supply data as input and use return for the result; console.log captures logs. No filesystem, network, shell, imports, packages, or async APIs. To process a file, read it with the existing read tool and pass its contents as input. To save results, use create_artifact or the separately permitted write/edit tools. Limits: 5 seconds, 64 MB guest memory, 60,000 output characters.",
        parameters: {
          type: "object",
          properties: {
            code: {
              type: "string",
              description: "JavaScript function body. Receives input; use return to produce a JSON-serializable result.",
            },
            input: {
              type: "string",
              description: "Optional input text, such as file contents or JSON text. Available as input inside the code. Parse with JSON.parse when needed.",
            },
          },
          required: ["code"],
          additionalProperties: false,
        },
      },
    });
  }

  if (options.enhancedMode) {
    tools.push({
      type: "function",
      function: {
        name: SCRATCHPAD_TOOL_NAME,
        description:
          "Write notes, findings, or intermediate results to a working scratchpad. Use this to keep track of information across multiple tool rounds. Notes are visible to you but hidden from the user unless expanded.",
        parameters: {
          type: "object",
          properties: {
            content: {
              type: "string",
              description: "Content to write to the scratchpad. Appends to existing notes.",
            },
          },
          required: ["content"],
          additionalProperties: false,
        },
      },
    });

    tools.push({
      type: "function",
      function: {
        name: ASK_QUESTION_TOOL_NAME,
        description:
          "Pause and ask the user one or more questions for clarification before proceeding. Use when you are uncertain about intent, need to choose between approaches, or require missing information. You may ask multiple questions in a single call — the user answers all before you continue.",
        parameters: {
          type: "object",
          properties: {
            questions: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  text: {
                    type: "string",
                    description: "The question to ask.",
                  },
                  options: {
                    type: "array",
                    items: { type: "string" },
                    description:
                      "Optional multiple-choice options. If provided, the user picks one. If omitted, the user types a free-text answer.",
                  },
                },
                required: ["text"],
              },
              description:
                "Array of questions to ask. Each can be multiple-choice (with options) or free-text (without options).",
            },
          },
          required: ["questions"],
          additionalProperties: false,
        },
      },
    });

    if (options.interactiveAnswersEnabled) {
      tools.push({
        type: "function",
        function: {
          name: INTERACTIVE_ANSWER_TOOL_NAME,
          description:
            "Compose an interactive answer: a live, self-contained UI page instead of prose. Use it when the answer is easier to explore than to read — such as adjustable inputs, comparisons, plans, checklists, calculations, step-by-step how-to, when interaction helps the user. Ordinary prose and lists can stay in chat. The program is an openui-lang document written with the component library described in the system prompt: it holds its own state in $variables, computes what it shows with @functions, and reacts to the user without another message. Compose the page for the user's actual content, never a template with placeholder rows. Do not repeat the program in your reply: write one short sentence about the answer and call this tool.",
          parameters: {
            type: "object",
            properties: {
              title: {
                type: "string",
                description: "Optional short heading for the block, under 80 characters. Omit it when the program's own Title already says it.",
              },
              program: {
                type: "string",
                description: "A complete OpenUI program starting with root = Col(...), or a JSON component document with named properties (type, children, text, etc.). See the system prompt.",
              },
            },
            required: ["program"],
            additionalProperties: false,
          },
        },
      });
    }
  }

  if (options.artifactsEnabled) {
    tools.push({
      type: "function",
      function: {
        name: HTML_PREVIEW_TOOL_NAME,
        description:
          "Display a visual or interactive element directly in your reply, such as a chart, diagram, calculator, filterable table, simulation, or mockup. Supply self-contained HTML with inline CSS, SVG, Canvas, and optional inline JavaScript. Use the built-in --veyra-surface, --veyra-text, --veyra-muted, --veyra-border, and --veyra-accent CSS colors where useful. All assets and data must be inline. Use real data or label examples as illustrative. Use create_artifact for a deliverable the user can save or reuse.",
        parameters: {
          type: "object",
          properties: {
            title: { type: "string", description: "Short accessible name for the preview." },
            html: { type: "string", description: "A complete HTML document or fragment, up to 512 KiB." },
            height: { type: "integer", minimum: 120, maximum: 720, description: "Optional height in pixels. Defaults to 360." },
          },
          required: ["title", "html"],
          additionalProperties: false,
        },
      },
    });
    tools.push({
      type: "function",
      function: {
        name: CREATE_ARTIFACT_TOOL_NAME,
        description:
          "Create one finished, self-contained deliverable attached to this reply for the user to save or reuse. Use preview_html when a visual or interactive element belongs directly in the reply. Formats: html for standalone pages, diagrams, reports, or mockups; document for editable Markdown; code for a downloadable source or configuration file. HTML may use inline CSS, SVG, and JavaScript. Use self-contained assets and grounded data. Code files are available for download. Return one artifact at most per assistant reply.",
        parameters: {
          type: "object",
          properties: {
            format: { type: "string", enum: ["html", "code", "document"] },
            title: { type: "string", description: "Short display title." },
            content: { type: "string", description: "Complete artifact source. Documents use Markdown." },
            language: { type: "string", description: "Optional language for code files, such as json, sql, yaml, python, or rust." },
            filename: { type: "string", description: "Optional single output filename, such as Dockerfile or package.json." },
          },
          required: ["format", "title", "content"],
          additionalProperties: false,
        },
      },
    });
  }

  return tools;
}

/**
 * The tool that lets the model load a Skill's instructions on demand.
 *
 * The system prompt advertises each Skill by name and description only; this
 * tool fetches the full instructions when the model decides they apply. That
 * keeps every Skill body out of the prompt until it is needed.
 */
export function buildUseSkillTool(skills: { slug: string; name: string; description: string }[]): ProviderToolDefinition | undefined {
  if (skills.length === 0) return undefined;
  const catalogue = skills.map((skill) => `- ${skill.slug}: ${skill.description}`).join("\n");
  return {
    type: "function",
    function: {
      name: USE_SKILL_TOOL_NAME,
      description:
        `Load the instructions for a Skill when the task matches it. These Skills are available:\n${catalogue}\n\nCall this before doing work a Skill covers, then follow the returned instructions. Call it only for a Skill whose description matches the current task.`,
      parameters: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: `The Skill to load: one of ${skills.map((skill) => skill.slug).join(", ")}.`,
            enum: skills.map((skill) => skill.slug),
          },
        },
        required: ["name"],
        additionalProperties: false,
      },
    },
  };
}

/** Short routing lines for the system prompt, mirroring the tool's catalogue. */
export function buildSkillCataloguePrompt(skills: { slug: string; name: string; description: string }[]): string {
  if (skills.length === 0) return "";
  const lines = skills.map((skill) => `<skill>\n  <name>${skill.slug}</name>\n  <description>${skill.description.replace(/<[^>]*>/g, "")}</description>\n</skill>`);
  return `The following Skills provide specialized instructions for specific tasks.\nUse the use_skill tool to load a Skill's instructions when the task matches its description.\n\n<available_skills>\n${lines.join("\n")}\n</available_skills>`;
}
