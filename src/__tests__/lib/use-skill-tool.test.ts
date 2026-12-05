import { describe, expect, it } from "vitest";
import { buildUseSkillTool, USE_SKILL_TOOL_NAME } from "@/lib/tool-registry";

const skills = [
  { slug: "pdf-tools", name: "PDF tools", description: "Extract text and tables from PDF files." },
  { slug: "release-notes", name: "Release notes", description: "Write concise release notes." },
];

describe("use_skill tool definition", () => {
  it("names every Skill in the enum so the model cannot invent one", () => {
    const tool = buildUseSkillTool(skills);
    expect(tool?.function.name).toBe(USE_SKILL_TOOL_NAME);
    expect(tool?.function.parameters).toMatchObject({
      type: "object",
      properties: { name: { type: "string", enum: ["pdf-tools", "release-notes"] } },
      required: ["name"],
      additionalProperties: false,
    });
  });

  it("describes each Skill so routing can be decided from the tool alone", () => {
    const description = String(buildUseSkillTool(skills)?.function.description);
    expect(description).toContain("pdf-tools: Extract text and tables from PDF files.");
    expect(description).toContain("release-notes: Write concise release notes.");
    expect(description).toContain("only for a Skill whose description matches");
  });

  it("returns undefined when there is nothing to load", () => {
    expect(buildUseSkillTool([])).toBeUndefined();
  });
});
