import { appendFileSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const tag = process.argv[2];
if (!tag?.startsWith("v") || tag.length === 1) {
  console.error("Usage: node scripts/release-notes.mjs v<version>");
  process.exit(1);
}

const version = tag.slice(1);
const changelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
const section = changelog.split(/^##[ \t]+/m).slice(1).find((entry) => {
  const heading = entry.split("\n", 1)[0].trimEnd();
  return heading === `[${version}]` || heading.startsWith(`[${version}] - `);
});
const notes = section?.split(/\r?\n/).slice(1).join("\n").trim();
if (!notes) {
  console.error(`No changelog notes found for ${tag}. Add a version section to CHANGELOG.md before releasing.`);
  process.exit(1);
}

if (process.env.GITHUB_OUTPUT) {
  const delimiter = `release_notes_${randomUUID()}`;
  appendFileSync(process.env.GITHUB_OUTPUT, `body<<${delimiter}\n${notes}\n${delimiter}\n`, "utf8");
} else {
  process.stdout.write(`${notes}\n`);
}
