import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { Config, PluginInput } from "@opencode-ai/plugin";
import { join } from "path";
import { tmpdir } from "os";
import { promises as fs } from "fs";
import { fileURLToPath } from "url";
import * as store from "../src/store";

// 独立临时目录（不复用可能残留的 env —— 见 snapshot.test.ts 同款注释）
const memDir = join(tmpdir(), `mymem-runtime-${Date.now()}`);
const projectDir = join(memDir, "workspace", "当前项目");
process.env.OPENCODE_PI_MEMORY_DIR = memDir;

// bun 单进程共享模块缓存：其他测试文件（如 integration.test.ts）顶层会覆盖 env，
// 而 MEM_DIR 在插件工厂调用时（applyMemoryDir）才解析 —— 每个测试前重设 env 保证自洽。
beforeEach(() => {
  process.env.OPENCODE_PI_MEMORY_DIR = memDir;
});

const mod = await import("../src/mymemory");
const originalFetch = globalThis.fetch;

const messages = [
  { info: { id: "m1", role: "user" }, parts: [{ type: "text", text: "A".repeat(120) }] },
  { info: { id: "m2", role: "user" }, parts: [{ type: "text", text: "B".repeat(120) }] },
  { info: { id: "m3", role: "user" }, parts: [{ type: "text", text: "C".repeat(120) }] },
];

function pluginInput(messageResponse: () => Promise<unknown>): PluginInput {
  return {
    client: {
      session: {
        messages: messageResponse,
        get: async () => ({ data: { directory: projectDir, projectID: "project-runtime" } }),
      },
    },
    project: { id: "project-runtime", worktree: projectDir, time: { created: Date.now(), updated: Date.now() } },
    directory: projectDir,
    worktree: projectDir,
    serverUrl: new URL("http://localhost"),
  } as unknown as PluginInput;
}

function toolContext() {
  return {
    sessionID: "session-runtime",
    messageID: "message-runtime",
    agent: "test",
    directory: projectDir,
    worktree: projectDir,
    abort: new AbortController().signal,
    metadata(_input: { title?: string; metadata?: Record<string, unknown> }) {},
    async ask(_input: { permission: string; patterns: string[]; always: string[]; metadata: Record<string, unknown> }) {},
  };
}

async function idle(hooks: Awaited<ReturnType<typeof mod.default>>, sessionID = "session-runtime") {
  await hooks.event?.({
    event: { type: "session.idle", properties: { sessionID } },
  } as unknown as Parameters<NonNullable<typeof hooks.event>>[0]);
}

beforeEach(async () => {
  await fs.rm(memDir, { recursive: true, force: true });
  await fs.mkdir(projectDir, { recursive: true });
  globalThis.fetch = originalFetch;
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await fs.rm(memDir, { recursive: true, force: true });
});

describe("runtime SDK contract and idle cursor", () => {
  test("registers namespaced slash commands without overriding user commands", async () => {
    const hooks = await mod.default(pluginInput(async () => ({ data: [] })));
    const config = {
      command: {
        mymem: { template: "USER-DEFINED", description: "keep me" },
      },
    } as Config;
    await hooks.config?.(config);

    expect(config.command?.mymem?.template).toBe("USER-DEFINED");
    expect(Object.keys(config.command ?? {}).sort()).toEqual([
      "mymem",
      "mymem-auto",
      "mymem-compr",
      "mymem-doctor",
      "mymem-endpoint",
      "mymem-model",
      "mymem-reset",
      "mymem-status",
      "mymem-thr",
    ]);
    expect(config.command?.["mymem-auto"]?.template).toContain('"action":"set_auto"');
    expect(config.command?.["mymem-auto"]?.template).toContain("$ARGUMENTS");
  });

  test("configuration tool updates settings atomically, preserves unknown fields, and redacts credentials", async () => {
    const secret = "TEST_SECRET_MUST_NOT_APPEAR";
    await fs.writeFile(join(memDir, "auto-memory.json"), JSON.stringify({
      futureSetting: { keep: true },
      extraction: {
        enabled: false,
        apiKey: secret,
        baseUrl: "https://example.invalid/v1",
      },
    }), "utf8");
    const hooks = await mod.default(pluginInput(async () => ({ data: [] })));
    const configTool = hooks.tool!.memory_config;
    const context = toolContext();

    expect(String(await configTool.execute({ action: "set_auto", value: "on" }, context))).toContain("ENABLED");
    await Promise.all([
      configTool.execute({ action: "set_threshold", value: "20000" }, context),
      configTool.execute({ action: "set_model", value: "provider/test-model" }, context),
      configTool.execute({ action: "set_compression", value: "on" }, context),
    ]);

    const written = JSON.parse(await fs.readFile(join(memDir, "auto-memory.json"), "utf8"));
    expect(written.futureSetting).toEqual({ keep: true });
    expect(written.extraction).toMatchObject({
      enabled: true,
      apiKey: secret,
      baseUrl: "https://example.invalid/v1",
      model: "provider/test-model",
    });
    expect(written.compression).toMatchObject({ enabled: true, triggerChars: 20000 });

    const status = String(await configTool.execute({ action: "status" }, context));
    const doctor = String(await configTool.execute({ action: "doctor" }, context));
    const help = String(await configTool.execute({ action: "help" }, context));
    expect(status).toContain("provider/test-model");
    expect(status).toContain("key hidden");
    expect(status).not.toContain(secret);
    expect(doctor).not.toContain(secret);
    expect(help).toContain("/mymem-compr on|off");
    expect(help).toContain("/mymem-compr now");
    expect(help).toContain("不会压缩当前 OpenCode 对话");
    expect(help).toContain("请记住：……");
  });

  test("status exposes project archive utilization, candidates, archive count, and trigger proximity", async () => {
    const slug = await store.resolveProjectIdentity("project-runtime", projectDir);
    const projectFile = store.projectMemoryPath(memDir, slug);
    await fs.mkdir(join(memDir, "projects", slug), { recursive: true });
    let active = "## 项目背景\n";
    for (let i = 1; i <= 5; i++) {
      active += `<!-- 2025-01-0${i} 10:00:00 [stat000${i}] -->\n#work_fact ${"archive-observable ".repeat(14)}${i}\n\n`;
    }
    const threshold = Math.ceil(active.length / 0.85);
    await fs.writeFile(projectFile, active, "utf8");
    await fs.writeFile(store.archivePath(memDir, slug), [
      "# 归档记忆",
      "## 2025-01",
      "<!-- 2025-01-01 10:00:00 [arch0001] -->",
      "#work_fact archived original",
      "",
      "<!-- 2025-01-02 10:00:00 [arch0002] -->",
      "#work_fact [archive digest] summary",
      "",
    ].join("\n"), "utf8");
    await fs.writeFile(join(memDir, "auto-memory.json"), JSON.stringify({
      compression: { enabled: false, triggerChars: threshold },
    }), "utf8");

    const hooks = await mod.default(pluginInput(async () => ({ data: [] })));
    const status = String(await hooks.tool!.memory_config.execute({ action: "status" }, toolContext()));
    expect(status).toContain(`Project archive usage: ${active.length.toLocaleString("en-US")} / ${threshold.toLocaleString("en-US")} characters (85%)`);
    expect(status).toContain("Archive trigger state: NEARING TRIGGER");
    expect(status).toContain("Eligible archive candidates: 5");
    expect(status).toContain("Archived original entries: 1");
    expect(status).toContain("Last archive compression: never recorded");
  });

  test("/mymem-compr now bypasses automatic switches but preserves archive safety and records observability", async () => {
    const slug = await store.resolveProjectIdentity("project-runtime", projectDir);
    const projectFile = store.projectMemoryPath(memDir, slug);
    await fs.mkdir(join(memDir, "projects", slug), { recursive: true });
    let active = "## 项目背景\n";
    for (let i = 1; i <= 5; i++) {
      active += `<!-- 2025-01-0${i} 10:00:00 [old0000${i}] -->\n#work_fact superseded implementation ${i}\n\n`;
    }
    active += "<!-- 2025-01-06 10:00:00 [task0001] -->\n#work_task unfinished work must stay active\n\n";
    await fs.writeFile(projectFile, active, "utf8");
    await fs.writeFile(join(memDir, "auto-memory.json"), JSON.stringify({
      extraction: { enabled: false, apiKey: "TEST_ONLY", baseUrl: "https://example.invalid/v1" },
      compression: { enabled: false, triggerChars: 100_000 },
    }), "utf8");

    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      const content = calls === 1
        ? '["old00001"]'
        : "### Decisions\nNone.\n### Facts\n- old implementation\n### Resolved\n- superseded";
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
    }) as unknown as typeof fetch;

    const hooks = await mod.default(pluginInput(async () => ({ data: [] })));
    const result = String(await hooks.tool!.memory_config.execute({ action: "set_compression", value: "now" }, toolContext()));
    expect(result).toContain("Manual archive completed: moved 1 safe entry");
    expect(calls).toBe(2);
    expect(await fs.readFile(projectFile, "utf8")).not.toContain("superseded implementation 1");
    expect(await fs.readFile(projectFile, "utf8")).toContain("unfinished work must stay active");
    expect(await fs.readFile(store.archivePath(memDir, slug), "utf8")).toContain("superseded implementation 1");

    const state = JSON.parse(await fs.readFile(join(memDir, ".state.json"), "utf8"));
    expect(state.lastCompressionByProject[slug]).toMatchObject({ archivedEntries: 1, mode: "manual" });
    const status = String(await hooks.tool!.memory_config.execute({ action: "status" }, toolContext()));
    expect(status).toContain("Archived original entries: 1");
    expect(status).toContain("Last archive compression:");
    expect(status).toContain("(manual, 1 entry)");
  });

  test("automatic compression still honors the threshold and records automatic mode", async () => {
    const slug = await store.resolveProjectIdentity("project-runtime", projectDir);
    const projectFile = store.projectMemoryPath(memDir, slug);
    await fs.mkdir(join(memDir, "projects", slug), { recursive: true });
    let active = "## 项目背景\n";
    for (let i = 1; i <= 5; i++) {
      active += `<!-- 2025-02-0${i} 10:00:00 [auto000${i}] -->\n#work_fact ${"superseded automatic candidate ".repeat(8)}${i}\n\n`;
    }
    await fs.writeFile(projectFile, active, "utf8");
    await fs.writeFile(join(memDir, "auto-memory.json"), JSON.stringify({
      extraction: { enabled: true, apiKey: "TEST_ONLY", baseUrl: "https://example.invalid/v1" },
      compression: { enabled: true, triggerChars: 1_000 },
    }), "utf8");

    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      const content = calls === 1
        ? '["auto0001"]'
        : "### Decisions\nNone.\n### Facts\n- old fact\n### Resolved\n- old implementation";
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
    }) as unknown as typeof fetch;

    const hooks = await mod.default(pluginInput(async () => ({
      data: [{ info: { id: "short-1", role: "user" }, parts: [{ type: "text", text: "short" }] }],
    })));
    await idle(hooks, "automatic-compression-session");

    expect(calls).toBe(2);
    expect(await fs.readFile(store.archivePath(memDir, slug), "utf8")).toContain("superseded automatic candidate");
    const state = JSON.parse(await fs.readFile(join(memDir, ".state.json"), "utf8"));
    expect(state.lastCompressionByProject[slug]).toMatchObject({ archivedEntries: 1, mode: "automatic" });
  });

  test("configuration changes hot-load on the next idle pipeline", async () => {
    await fs.writeFile(join(memDir, "auto-memory.json"), JSON.stringify({
      extraction: {
        enabled: false,
        apiKey: "TEST_ONLY",
        baseUrl: "https://example.invalid/v1",
      },
    }), "utf8");
    const requests: Array<{ url: string; model?: string }> = [];
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      requests.push({ url: String(input), model: body.model });
      return new Response(JSON.stringify({ choices: [{ message: { content: "[]" } }] }), { status: 200 });
    }) as unknown as typeof fetch;

    const hooks = await mod.default(pluginInput(async () => ({ data: messages })));
    const context = toolContext();
    await hooks.tool!.memory_config.execute({ action: "set_model", value: "hot/model-v1" }, context);
    await hooks.tool!.memory_config.execute({ action: "set_auto", value: "on" }, context);
    await idle(hooks, "hot-config-session");

    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((request) => request.url === "https://example.invalid/v1/chat/completions")).toBe(true);
    expect(requests.every((request) => request.model === "hot/model-v1")).toBe(true);
  });

  test("rejects unsafe values, preserves malformed config, and reset never deletes memory", async () => {
    const hooks = await mod.default(pluginInput(async () => ({ data: [] })));
    const configTool = hooks.tool!.memory_config;
    const context = toolContext();
    expect(String(await configTool.execute({ action: "set_threshold", value: "999" }, context))).toContain("1000-10000000");
    expect(String(await configTool.execute({ action: "set_endpoint", value: "http://example.com/v1" }, context))).toContain("HTTPS URL");
    expect(String(await configTool.execute({ action: "set_endpoint", value: "https://user:password@example.com/v1" }, context))).toContain("HTTPS URL");
    expect(String(await configTool.execute({ action: "set_model", value: "bad model with spaces" }, context))).toContain("Usage");

    await fs.writeFile(join(memDir, "MEMORY.md"), "PRESERVE-MEMORY", "utf8");
    await fs.writeFile(join(memDir, "auto-memory.json"), JSON.stringify({ extraction: { enabled: "yes" } }), "utf8");
    expect(String(await configTool.execute({ action: "doctor" }, context))).toContain("FAIL Configuration schema");
    await fs.writeFile(join(memDir, "auto-memory.json"), "{ definitely broken", "utf8");
    const failed = String(await configTool.execute({ action: "set_model", value: "safe-model" }, context));
    expect(failed).toContain("malformed JSON");
    expect(await fs.readFile(join(memDir, "auto-memory.json"), "utf8")).toBe("{ definitely broken");
    expect(String(await configTool.execute({ action: "doctor" }, context))).toContain("FAIL Configuration is invalid");

    const reset = String(await configTool.execute({ action: "reset" }, context));
    expect(reset).toContain("Existing memory data was preserved");
    expect(await fs.readFile(join(memDir, "MEMORY.md"), "utf8")).toBe("PRESERVE-MEMORY");
    expect(JSON.parse(await fs.readFile(join(memDir, "auto-memory.json"), "utf8"))).toEqual({
      extraction: { enabled: false },
      compression: { enabled: false, triggerChars: 12000 },
      injection: { codegraphHint: false },
    });
  });

  test("automatic remote processing is privacy-off by default", async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      throw new Error("must not be called");
    }) as unknown as typeof fetch;
    const hooks = await mod.default(pluginInput(async () => ({ data: messages })));
    await idle(hooks);
    expect(fetchCalls).toBe(0);
    const state = JSON.parse(await fs.readFile(join(memDir, ".state.json"), "utf8"));
    expect(state.sessionCursors["session-runtime"].contentHash).toMatch(/^[0-9a-f]{64}$/);
    const status = await hooks.tool!.memory_status.execute({}, toolContext());
    expect(String(status)).toContain("DISABLED (privacy default");
  });

  test("current `{ data }` message shape, successful empty extraction, and sequential dedup", async () => {
    await fs.writeFile(join(memDir, "auto-memory.json"), JSON.stringify({
      extraction: { enabled: true, apiKey: "TEST_ONLY", baseUrl: "https://example.invalid" },
      compression: { enabled: false },
    }), "utf8");
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response(JSON.stringify({ choices: [{ message: { content: "[]" } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const hooks = await mod.default(pluginInput(async () => ({ data: messages })));
    await idle(hooks);
    await idle(hooks);
    expect(fetchCalls).toBe(2);
  });

  test("concurrent duplicate idle events share one in-flight job", async () => {
    await fs.writeFile(join(memDir, "auto-memory.json"), JSON.stringify({
      extraction: { enabled: true, apiKey: "TEST_ONLY", baseUrl: "https://example.invalid" },
    }), "utf8");
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return new Response(JSON.stringify({ choices: [{ message: { content: "[]" } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const hooks = await mod.default(pluginInput(async () => ({ data: messages })));
    await Promise.all([idle(hooks), idle(hooks)]);
    expect(fetchCalls).toBe(2);
  });

  test("separate plugin processes share a persistent session workflow lock", async () => {
    await fs.writeFile(join(memDir, "auto-memory.json"), JSON.stringify({
      extraction: { enabled: true, apiKey: "TEST_ONLY", baseUrl: "https://example.invalid" },
    }), "utf8");
    const fixture = fileURLToPath(new URL("./fixtures/cross-process-idle.ts", import.meta.url));
    const fetchLog = join(memDir, "cross-process-fetch.log");
    const gate = join(memDir, "cross-process-start.gate");
    const workers = Array.from({ length: 4 }, () => Bun.spawn({
      cmd: [process.execPath, fixture, memDir, projectDir, fetchLog, gate],
      stdout: "pipe",
      stderr: "pipe",
    }));
    await fs.writeFile(gate, "go", "utf8");
    expect(await Promise.all(workers.map((worker) => worker.exited))).toEqual([0, 0, 0, 0]);
    const fetches = (await fs.readFile(fetchLog, "utf8")).trim().split("\n").filter(Boolean);
    expect(fetches).toHaveLength(2); // one successful-empty extraction performs its one confirmation retry
    const state = JSON.parse(await fs.readFile(join(memDir, ".state.json"), "utf8"));
    expect(state.sessionCursors["shared-cross-process-session"].contentHash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("transport failure does not advance cursor and is retried", async () => {
    await fs.writeFile(join(memDir, "auto-memory.json"), JSON.stringify({
      extraction: { enabled: true, apiKey: "TEST_ONLY", baseUrl: "https://example.invalid" },
    }), "utf8");
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response("failure", { status: 503 });
    }) as unknown as typeof fetch;
    const hooks = await mod.default(pluginInput(async () => ({ data: messages })));
    await idle(hooks);
    await idle(hooks);
    expect(fetchCalls).toBe(4);
    const state = await fs.readFile(join(memDir, ".state.json"), "utf8").catch(() => "");
    expect(state).not.toContain("session-runtime");
  });

  test("SDK error wrapper does not create a processed cursor", async () => {
    const hooks = await mod.default(pluginInput(async () => ({ error: { message: "session missing" } })));
    await idle(hooks);
    expect(await fs.readFile(join(memDir, ".state.json"), "utf8").catch(() => "")).toBe("");
  });

  test("session.get `{ data }` fallback resolves project identity when PluginInput context is absent", async () => {
    const fallbackDir = join(memDir, "fallback-project");
    const slug = await store.resolveProjectIdentity("fallback-id", fallbackDir);
    await fs.mkdir(join(memDir, "projects", slug), { recursive: true });
    await fs.writeFile(
      store.projectMemoryPath(memDir, slug),
      "## 项目背景\n<!-- 2026-08-06 10:00:00 [fallback] -->\n#work_fact WRAPPED-SESSION-DATA\n",
      "utf8",
    );
    const input = {
      client: {
        session: {
          messages: async () => ({ data: [] }),
          get: async () => ({ data: { directory: fallbackDir, projectID: "fallback-id" } }),
        },
      },
    } as unknown as PluginInput;
    const hooks = await mod.default(input);
    const output = { system: [] as string[] };
    await hooks["experimental.chat.system.transform"]?.(
      { sessionID: "fallback-session", model: {} } as Parameters<NonNullable<typeof hooks["experimental.chat.system.transform"]>>[0],
      output,
    );
    expect(output.system[0]).toContain("WRAPPED-SESSION-DATA");
  });
});

describe("project-scoped tools and recovery", () => {
  test("skill mutations reject schema-valid registry paths outside the managed root", async () => {
    const victimDir = join(memDir, "must-not-move");
    const victimFile = join(victimDir, "SKILL.md");
    await fs.mkdir(victimDir, { recursive: true });
    await fs.writeFile(victimFile, "safe", "utf8");
    await store.writeSkillRegistry(join(memDir, "skills-registry.json"), {
      skills: [{
        name: "unsafe-skill",
        path: victimFile,
        promotedAt: new Date().toISOString(),
        sourceEntryIds: ["evidence"],
        status: "active",
      }],
    });
    const hooks = await mod.default(pluginInput(async () => ({ data: [] })));
    const result = await hooks.tool!.memory_skill.execute({ action: "demote", name: "unsafe-skill" }, toolContext());
    expect(String(result)).toContain("unsafe registry path");
    expect(await fs.readFile(victimFile, "utf8")).toBe("safe");
  });

  test("restore recovers a crashed claim without duplicating an already-written block", async () => {
    const hooks = await mod.default(pluginInput(async () => ({ data: [] })));
    const context = toolContext();
    const slug = await store.resolveProjectIdentity("project-runtime", projectDir);
    await hooks.tool!.memory_write.execute({
      content: "CRASHED-RESTORE-IDEMPOTENCY",
      target: "long_term",
      scope: "project",
    }, context);
    const forgotten = await hooks.tool!.memory_forget.execute({
      target: "project",
      match: "CRASHED-RESTORE-IDEMPOTENCY",
    }, context);
    const recoveryID = String(forgotten).match(/[0-9a-f-]{36}/)?.[0];
    expect(recoveryID).toBeTruthy();
    const recoveryFile = join(memDir, "recovery", `${recoveryID}.json`);
    const record = JSON.parse(await fs.readFile(recoveryFile, "utf8"));
    await fs.rename(recoveryFile, `${recoveryFile}.restoring`);
    await store.appendToSection(
      store.projectMemoryPath(memDir, slug),
      store.PROJECT_SECTIONS.background,
      `\n${record.removedContent[0]}\n`,
    );

    const result = await hooks.tool!.memory_restore.execute({ id: recoveryID! }, context);
    expect(String(result)).toContain("already present");
    const target = await fs.readFile(store.projectMemoryPath(memDir, slug), "utf8");
    expect((target.match(/CRASHED-RESTORE-IDEMPOTENCY/g) ?? []).length).toBe(1);
    expect(await fs.stat(`${recoveryFile}.restoring`).catch(() => null)).toBeNull();
  });

  test("search caches notice external file changes and bound daily-log I/O", async () => {
    const hooks = await mod.default(pluginInput(async () => ({ data: [] })));
    const context = toolContext();
    expect(String(await hooks.tool!.memory_search.execute({ query: "   ", scope: "global" }, context)))
      .toContain("non-empty query");
    await hooks.tool!.memory_write.execute({
      content: "#work_fact architecture uses PostgreSQL connection pooling",
      target: "long_term",
      scope: "global",
    }, context);
    const first = await hooks.tool!.memory_search.execute({ query: "PostgreSQL architecture", scope: "global" }, context);
    expect(String(first)).toContain("PostgreSQL connection pooling");

    await fs.writeFile(
      join(memDir, "MEMORY.md"),
      "<!-- 2026-08-06 10:00:00 [external1] -->\n#work_fact Kubernetes release validation process\n",
      "utf8",
    );
    const refreshed = await hooks.tool!.memory_search.execute({ query: "Kubernetes process", scope: "global" }, context);
    expect(String(refreshed)).toContain("Kubernetes release validation process");
    expect(String(refreshed)).not.toContain("PostgreSQL connection pooling");

    const dailyDir = join(memDir, "daily");
    await fs.mkdir(dailyDir, { recursive: true });
    await fs.writeFile(join(dailyDir, "2099-01-01.md"), "ONLY-IN-SECOND-NEWEST\n", "utf8");
    await fs.writeFile(join(dailyDir, "2099-01-02.md"), "NEWEST-LOG\n", "utf8");
    const bounded = await hooks.tool!.memory_search.execute({ query: "ONLY-IN-SECOND-NEWEST", scope: "global", dailyDays: 1 }, context);
    expect(String(bounded)).toContain("No matches");
    const expanded = await hooks.tool!.memory_search.execute({ query: "ONLY-IN-SECOND-NEWEST", scope: "global", dailyDays: 2 }, context);
    expect(String(expanded)).toContain("ONLY-IN-SECOND-NEWEST");
  });

  test("write/read/search/forget/restore and archive read stay in current project", async () => {
    const hooks = await mod.default(pluginInput(async () => ({ data: [] })));
    const context = toolContext();
    const slug = await store.resolveProjectIdentity("project-runtime", projectDir);
    const write = await hooks.tool!.memory_write.execute({
      content: "PROJECT-ONLY-SECRET",
      target: "long_term",
      scope: "project",
    }, context);
    expect(String(write)).toContain(slug);
    expect(await fs.readFile(store.projectMemoryPath(memDir, slug), "utf8")).toContain("PROJECT-ONLY-SECRET");
    expect(await fs.readFile(join(memDir, "MEMORY.md"), "utf8").catch(() => "")).toBe("");

    const read = await hooks.tool!.memory_read.execute({ target: "project" }, context);
    expect(String(read)).toContain("PROJECT-ONLY-SECRET");
    const search = await hooks.tool!.memory_search.execute({ query: "PROJECT-ONLY-SECRET", scope: "project" }, context);
    expect(String(search)).toContain("PROJECT-ONLY-SECRET");

    await store.appendToSection(
      store.projectMemoryPath(memDir, slug),
      store.PROJECT_SECTIONS.decisions,
      "\n<!-- 2026-08-06 10:00:00 [keepnext] -->\n#work_fact KEEP-NEXT-SECTION\n",
    );

    const forgotten = await hooks.tool!.memory_forget.execute({ target: "project", match: "PROJECT-ONLY-SECRET" }, context);
    const recoveryID = String(forgotten).match(/[0-9a-f-]{36}/)?.[0];
    expect(recoveryID).toBeTruthy();
    const record = JSON.parse(await fs.readFile(join(memDir, "recovery", `${recoveryID}.json`), "utf8"));
    expect(record).toMatchObject({ version: 2, target: "project", projectId: "project-runtime", projectSlug: slug });
    const afterForget = await fs.readFile(store.projectMemoryPath(memDir, slug), "utf8");
    expect(afterForget).toContain(store.PROJECT_SECTIONS.decisions);
    expect(afterForget).toContain("KEEP-NEXT-SECTION");
    await hooks.tool!.memory_restore.execute({ id: recoveryID! }, context);
    expect(await fs.readFile(store.projectMemoryPath(memDir, slug), "utf8")).toContain("PROJECT-ONLY-SECRET");

    await store.appendToSection(
      store.projectMemoryPath(memDir, slug),
      store.PROJECT_SECTIONS.methods,
      "\n<!-- 2026-08-06 10:01:00 [method1] -->\n#work_method METHOD-RESTORE-SECTION\n",
    );
    const forgottenMethod = await hooks.tool!.memory_forget.execute({ target: "project", match: "METHOD-RESTORE-SECTION" }, context);
    const methodRecoveryID = String(forgottenMethod).match(/[0-9a-f-]{36}/)?.[0];
    expect(methodRecoveryID).toBeTruthy();
    await hooks.tool!.memory_restore.execute({ id: methodRecoveryID! }, context);
    const restoredMethod = store.parseMemoryDocument(await fs.readFile(store.projectMemoryPath(memDir, slug), "utf8"))
      .find((entry) => entry.content.includes("METHOD-RESTORE-SECTION"));
    expect(restoredMethod?.section).toBe(store.PROJECT_SECTIONS.methods);

    await store.appendToArchive(
      store.archivePath(memDir, slug),
      "2026-01",
      "<!-- 2026-01-01 10:00:00 [archive1] -->\n<!-- archived-from-section: decisions -->\n#work_fact archived-searchable",
    );
    await store.appendToArchive(
      store.archivePath(memDir, slug),
      "2026-02",
      "<!-- 2026-02-01 10:00:00 [archive2] -->\n#work_fact keep-in-archive",
    );
    expect(String(await hooks.tool!.memory_read.execute({ target: "archive" }, context))).toContain("archived-searchable");
    expect(String(await hooks.tool!.memory_search.execute({ query: "archived-searchable", scope: "archive" }, context))).toContain("archived-searchable");
    expect(String(await hooks.tool!.memory_unarchive.execute({ id: "archive1" }, context))).toContain("Unarchived");
    const afterUnarchive = await fs.readFile(store.projectMemoryPath(memDir, slug), "utf8");
    expect(store.parseMemoryDocument(afterUnarchive).find((entry) => entry.id === "archive1")?.section)
      .toBe(store.PROJECT_SECTIONS.decisions);
    const remainingArchive = await fs.readFile(store.archivePath(memDir, slug), "utf8");
    expect(remainingArchive).not.toContain("archived-searchable");
    expect(remainingArchive).toContain("## 2026-02");
    expect(remainingArchive).toContain("keep-in-archive");
  });

  test("exact resurfacing automatically reactivates one unambiguous archived entry", async () => {
    await fs.writeFile(join(memDir, "auto-memory.json"), JSON.stringify({
      extraction: { enabled: true, apiKey: "TEST_ONLY", baseUrl: "https://example.invalid" },
      compression: { enabled: false },
    }), "utf8");
    const slug = await store.resolveProjectIdentity("project-runtime", projectDir);
    await store.appendToArchive(
      store.archivePath(memDir, slug),
      "2025-01",
      "<!-- 2025-01-01 10:00:00 [resurf01] -->\n<!-- archived-from-section: background -->\n#work_fact RESURFACED-EXACT-MEMORY",
    );
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify([
        { type: "work_fact", scope: "project", priority: 80, content: "RESURFACED-EXACT-MEMORY" },
      ]) } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const hooks = await mod.default(pluginInput(async () => ({ data: messages })));
    await idle(hooks, "resurfacing-session");
    expect(fetchCalls).toBe(1);
    expect(await fs.readFile(store.projectMemoryPath(memDir, slug), "utf8")).toContain("RESURFACED-EXACT-MEMORY");
    expect(await fs.readFile(store.archivePath(memDir, slug), "utf8")).not.toContain("RESURFACED-EXACT-MEMORY");
  });
});
