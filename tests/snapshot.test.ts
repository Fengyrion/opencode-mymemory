/**
 * 快照 slug 隔离测试：多会话（不同项目）的注入互不串台
 * 纯离线（mock client，无 LLM）
 */
import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { join } from "path";
import { tmpdir } from "os";
import { promises as fs } from "fs";
import type { PluginInput } from "@opencode-ai/plugin";

// 独立临时目录（不复用可能残留的 env —— bun 单进程共享模块缓存，其他测试文件的
// 顶层 env 覆盖会影响这里；工厂会在 beforeAll 里按当前 env 重新解析 MEM_DIR）
const tmpMem = join(tmpdir(), `mymem-snap-${Date.now()}`);
process.env.OPENCODE_PI_MEMORY_DIR = tmpMem;

type Hooks = Awaited<ReturnType<(typeof import("../src/mymemory"))["default"]>>;
let hooks!: Hooks;
const slugA = "project-a";
const slugB = "project-b";

beforeAll(async () => {
  // 防御：其他测试文件顶层可能已覆盖 env；每次工厂调用前重设，确保 MEM_DIR 指向本文件目录
  process.env.OPENCODE_PI_MEMORY_DIR = tmpMem;
  const mod = await import("../src/mymemory");
  // mock client：session.get 按 sessionID 返回不同项目的 directory
  const sessions: Record<string, string> = {
    ses_a: join(tmpMem, slugA),
    ses_b: join(tmpMem, slugB),
  };
  hooks = await mod.default({ client: {
    session: {
      messages: async () => ({ data: [] }),
      get: async ({ path }: { path: { id: string } }) => ({ directory: sessions[path.id] }),
    },
  } } as unknown as PluginInput);
  // 预置两个项目的记忆文件
  await fs.mkdir(join(tmpMem, "projects", slugA), { recursive: true });
  await fs.mkdir(join(tmpMem, "projects", slugB), { recursive: true });
  await fs.writeFile(join(tmpMem, "projects", slugA, "MEMORY.md"), "## 决策与约定\n<!-- 2026-08-06 10:00:00 [aaa11111] -->\n#work_fact SECRET-OF-A\n", "utf8");
  await fs.writeFile(join(tmpMem, "projects", slugB, "MEMORY.md"), "## 决策与约定\n<!-- 2026-08-06 10:00:00 [bbb22222] -->\n#work_fact SECRET-OF-B\n", "utf8");
});

afterAll(async () => {
  await fs.rm(tmpMem, { recursive: true, force: true }).catch(() => {});
});

describe("snapshot isolation across projects", () => {
  test("session A gets only project A memory", async () => {
    const out = { system: [] as string[] };
    await hooks["experimental.chat.system.transform"]?.(
      { sessionID: "ses_a", model: {} } as Parameters<NonNullable<Hooks["experimental.chat.system.transform"]>>[0],
      out,
    );
    expect(out.system[0]).toContain("## Project Memory (project-a)");
    expect(out.system[0]).toContain("SECRET-OF-A");
    expect(out.system[0]).not.toContain("SECRET-OF-B");
  });
  test("session B gets only project B memory (no cross-talk)", async () => {
    const out = { system: [] as string[] };
    await hooks["experimental.chat.system.transform"]?.(
      { sessionID: "ses_b", model: {} } as Parameters<NonNullable<Hooks["experimental.chat.system.transform"]>>[0],
      out,
    );
    expect(out.system[0]).toContain("## Project Memory (project-b)");
    expect(out.system[0]).toContain("SECRET-OF-B");
    expect(out.system[0]).not.toContain("SECRET-OF-A");
  });
  test("session A cache stable after B was injected", async () => {
    const out = { system: [] as string[] };
    await hooks["experimental.chat.system.transform"]?.(
      { sessionID: "ses_a", model: {} } as Parameters<NonNullable<Hooks["experimental.chat.system.transform"]>>[0],
      out,
    );
    expect(out.system[0]).toContain("SECRET-OF-A");
    expect(out.system[0]).not.toContain("SECRET-OF-B");
  });
  test("checkpoint cache refreshes after another process changes project memory", async () => {
    const file = join(tmpMem, "projects", slugA, "MEMORY.md");
    await fs.writeFile(
      file,
      "## 决策与约定\n<!-- 2026-08-06 10:01:00 [ccc33333] -->\n#work_fact EXTERNAL-WRITER-UPDATED-CONTENT\n",
      "utf8",
    );
    const out = { system: [] as string[] };
    await hooks["experimental.chat.system.transform"]?.(
      { sessionID: "ses_a", model: {} } as Parameters<NonNullable<Hooks["experimental.chat.system.transform"]>>[0],
      out,
    );
    expect(out.system[0]).toContain("EXTERNAL-WRITER-UPDATED-CONTENT");
    expect(out.system[0]).not.toContain("SECRET-OF-A");
  });
});
