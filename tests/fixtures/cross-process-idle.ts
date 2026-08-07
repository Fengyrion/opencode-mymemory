import type { PluginInput } from "@opencode-ai/plugin";
import { join } from "path";
import { promises as fs } from "fs";
import * as store from "../../src/store";

const [memDir, projectDir, fetchLog, gateFile] = process.argv.slice(2);
if (!memDir || !projectDir || !fetchLog || !gateFile) {
  throw new Error("usage: cross-process-idle <memDir> <projectDir> <fetchLog> <gateFile>");
}
process.env.OPENCODE_PI_MEMORY_DIR = memDir;
const mod = await import("../../src/mymemory");

while (!(await fs.stat(gateFile).then(() => true).catch(() => false))) {
  await new Promise((resolve) => setTimeout(resolve, 5));
}

globalThis.fetch = (async () => {
  await store.appendFileQueued(fetchLog, "fetch\n");
  return new Response(JSON.stringify({ choices: [{ message: { content: "[]" } }] }), { status: 200 });
}) as unknown as typeof fetch;

const messages = [
  { info: { id: "m1", role: "user" }, parts: [{ type: "text", text: "A".repeat(120) }] },
  { info: { id: "m2", role: "user" }, parts: [{ type: "text", text: "B".repeat(120) }] },
  { info: { id: "m3", role: "user" }, parts: [{ type: "text", text: "C".repeat(120) }] },
];
const input = {
  client: {
    session: {
      messages: async () => ({ data: messages }),
      get: async () => ({ data: { directory: projectDir, projectID: "cross-process-project" } }),
    },
  },
  project: { id: "cross-process-project", worktree: projectDir, time: { created: Date.now(), updated: Date.now() } },
  directory: projectDir,
  worktree: projectDir,
  serverUrl: new URL("http://localhost"),
} as unknown as PluginInput;
const hooks = await mod.default(input);
await hooks.event?.({
  event: { type: "session.idle", properties: { sessionID: "shared-cross-process-session" } },
} as unknown as Parameters<NonNullable<typeof hooks.event>>[0]);
