import { readSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const dist = join(process.env.VEYRA_PI_ROOT, "dist");
const load = (file) => import(pathToFileURL(join(dist, file)).href);
process.argv[1] = join(dist, "cli.js");
const [{ main }, { setupCli }] = await Promise.all([load("main.js"), load("cli/setup.js")]);

// Read only the launch frame. Pi takes over stdin for its own JSONL RPC
// protocol, and the host may already have written the first prompt.
function readFramePart(size) {
  const buffer = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const count = readSync(0, buffer, offset, size - offset);
    if (count === 0) return null;
    offset += count;
  }
  return buffer;
}

await new Promise((resolve, reject) => {
  process.stdout.write('{"type":"veyra_preloaded"}\n', (error) => error ? reject(error) : resolve());
});
const header = readFramePart(4);
if (header) {
  const frame = readFramePart(header.readUInt32LE());
  if (frame) {
    const { args, cwd, env } = JSON.parse(frame.toString("utf8"));
    process.chdir(cwd);
    Object.assign(process.env, env);
    process.argv.push(...args);
    setupCli();
    await main(args);
  }
}
