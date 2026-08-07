import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import * as store from "../src/store";
import { tmpdir } from "os";
import { join } from "path";
import { promises as fs } from "fs";
import { fileURLToPath } from "url";

describe("store: parseEntriesBySection", () => {
  test("groups entries under known sections; pre-section entries go to leading", () => {
    const text = [
      "# MEMORY",
      "",
      "<!-- 2026-08-05 10:00:00 [a0000001] -->",
      "#work_fact leading entry",
      "",
      "## 决策与约定",
      "<!-- 2026-08-05 10:00:01 [a0000002] -->",
      "#work_fact decision",
      "",
      "## 方法与经验",
      "<!-- 2026-08-05 10:00:02 [a0000003] -->",
      "#work_method method",
    ].join("\n");
    const map = store.parseEntriesBySection(text);
    expect(map.get("leading")?.map((e) => e.content).join()).toContain("leading entry");
    expect(map.get("## 决策与约定")?.length).toBe(1);
    expect(map.get("## 方法与经验")?.length).toBe(1);
    expect(map.size).toBe(3);
  });

  test("'## ' inside entry content is not treated as a section boundary", () => {
    const text = [
      "## 项目背景",
      "<!-- 2026-08-05 10:00:00 [a0000004] -->",
      "#work_fact with ## 伪标题 inside",
      "<!-- 2026-08-05 10:00:01 [a0000005] -->",
      "#work_fact second",
    ].join("\n");
    const map = store.parseEntriesBySection(text);
    expect(map.get("## 项目背景")?.length).toBe(2);
  });
});

describe("store: importPiMemory (v2 item 5)", () => {
  const tmp = join(tmpdir(), `mymem-import-${Date.now()}`);
  const memDir = join(tmp, "mem");
  const piDir = join(tmp, "pi");

  beforeAll(async () => {
    // pi 全局记忆
    await fs.mkdir(piDir, { recursive: true });
    await fs.writeFile(
      join(piDir, "MEMORY.md"),
      [
        "# MEMORY",
        "",
        "<!-- 2026-08-01 09:00:00 [p0000001] -->",
        "#work_fact pi global pref: use pnpm",
        "",
        "<!-- 2026-08-02 09:00:00 [p0000002] -->",
        "#work_fact pi global taboo: never commit node_modules",
      ].join("\n"),
      "utf8",
    );
    // pi 项目记忆（分节）
    await fs.mkdir(join(piDir, "projects", "my-stock-app"), { recursive: true });
    await fs.writeFile(
      join(piDir, "projects", "my-stock-app", "MEMORY.md"),
      [
        "<!-- 2026-08-01 10:00:00 [p0000003] -->",
        "#work_fact data layer uses akshare",
        "",
        "## 决策与约定",
        "<!-- 2026-08-01 10:05:00 [p0000004] -->",
        "#work_fact decision: wrap 4 kline interfaces",
        "",
        "## 方法与经验",
        "<!-- 2026-08-02 10:00:00 [p0000005] -->",
        "#work_method MACD + MA20/60",
      ].join("\n"),
      "utf8",
    );
    // 空项目目录（无 MEMORY.md）
    await fs.mkdir(join(piDir, "projects", "empty-proj"), { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  test("imports global entries into MEMORY.md manual area", async () => {
    const res = await store.importPiMemory(memDir, piDir);
    expect(res.total).toBe(5);
    const content = await fs.readFile(join(memDir, "MEMORY.md"), "utf8");
    expect(content).toContain("pi global pref: use pnpm");
    expect(content).toContain("imported-from: pi/global");
    // 手动区在文件顶部（分区节之前）：文件以导入横幅开头
    expect(content.trimStart().startsWith("<!-- imported-from: pi/global")).toBe(true);
  });

  test("project entries land in mapped sections with fresh ids", async () => {
    const proj = join(memDir, "projects", "my-stock-app", "MEMORY.md");
    const content = await fs.readFile(proj, "utf8");
    expect(content).toContain("data layer uses akshare"); // leading → 项目背景
    expect(content).toContain("## 决策与约定");
    expect(content).toContain("decision: wrap 4 kline interfaces");
    expect(content).toContain("## 方法与经验");
    expect(content).toContain("MACD + MA20/60");
    // 新 id 不与 pi 原 id 相同
    expect(content).not.toContain("[p0000003]");
    expect(content).toContain("imported-from: pi/my-stock-app");
    // 全部条目可解析
    const entries = store.parseEntries(content);
    expect(entries.length).toBe(3);
  });

  test("re-import is idempotent (skip); force re-imports", async () => {
    const res = await store.importPiMemory(memDir, piDir);
    expect(res.log.some((l) => l.includes("already imported"))).toBe(true);
    const before = await fs.readFile(join(memDir, "MEMORY.md"), "utf8");
    expect((before.match(/pi global pref/g) ?? []).length).toBe(1);
    const resForce = await store.importPiMemory(memDir, piDir, { force: true });
    expect(resForce.log.some((l) => l.includes("already imported"))).toBe(false);
  });

  test("dryRun writes nothing", async () => {
    const freshMem = join(tmp, "mem-dry");
    const res = await store.importPiMemory(freshMem, piDir, { dryRun: true });
    expect(res.total).toBe(5);
    expect(res.log.some((l) => l.includes("entries"))).toBe(true);
    await expect(fs.readdir(freshMem)).rejects.toThrow();
  });

  test("specific slug import only", async () => {
    const freshMem = join(tmp, "mem-one");
    const res = await store.importPiMemory(freshMem, piDir, { slugs: ["my-stock-app"] });
    expect(res.total).toBe(3); // 只项目 3 条，不导全局
    await expect(fs.readFile(join(freshMem, "MEMORY.md"), "utf8")).rejects.toThrow();
    await expect(fs.readFile(join(freshMem, "projects", "my-stock-app", "MEMORY.md"), "utf8")).resolves.toContain("akshare");
  });

  test("project without MEMORY.md is skipped gracefully", async () => {
    const res = await store.importPiMemory(memDir, piDir, { slugs: ["empty-proj"] });
    expect(res.log.some((l) => l.includes("no MEMORY.md"))).toBe(true);
    expect(res.total).toBe(0);
  });
});

describe("store: importAgentsMd (v2 item 5)", () => {
  const tmp = join(tmpdir(), `mymem-agents-${Date.now()}`);
  const memDir = join(tmp, "mem");
  const root = join(tmp, "myproj");

  beforeAll(async () => {
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(
      join(root, "AGENTS.md"),
      [
        "# My Project",
        "",
        "## Architecture",
        "Data layer wraps akshare APIs.",
        "",
        "## Testing",
        "bun test must pass before commit.",
      ].join("\n"),
      "utf8",
    );
  });

  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  test("imports ## sections into 决策与约定 with markers", async () => {
    const res = await store.importAgentsMd(memDir, root);
    expect(res.total).toBe(2);
    const target = join(memDir, "projects", "myproj", "MEMORY.md");
    const content = await fs.readFile(target, "utf8");
    expect(content).toContain("[AGENTS.md import] Architecture");
    expect(content).toContain("[AGENTS.md import] Testing");
    expect(content).toContain("## 决策与约定");
    expect(content).toContain("imported-from: agents_md");
  });

  test("second import skipped by marker; force re-imports", async () => {
    const res = await store.importAgentsMd(memDir, root);
    expect(res.log.some((l) => l.includes("already imported"))).toBe(true);
    const content = await fs.readFile(join(memDir, "projects", "myproj", "MEMORY.md"), "utf8");
    expect((content.match(/\[AGENTS\.md import\]/g) ?? []).length).toBe(2);
    const resForce = await store.importAgentsMd(memDir, root, { force: true });
    expect(resForce.log.some((l) => l.includes("already imported"))).toBe(false);
  });

  test("missing marker after a crash is repaired without duplicating imported entries", async () => {
    const crashMem = join(tmp, "mem-crash-retry");
    await store.importAgentsMd(crashMem, root);
    const target = join(crashMem, "projects", "myproj", "MEMORY.md");
    const before = (await fs.readFile(target, "utf8")).replace(/^<!-- imported-from: agents_md[^\n]*-->\r?\n?/m, "");
    await fs.writeFile(target, before, "utf8");
    const retried = await store.importAgentsMd(crashMem, root);
    expect(retried.total).toBe(0);
    const after = await fs.readFile(target, "utf8");
    expect((after.match(/\[AGENTS\.md import\]/g) ?? []).length).toBe(2);
    expect((after.match(/imported-from: agents_md/g) ?? []).length).toBe(1);
  });

  test("concurrent importer processes share one idempotency transaction", async () => {
    const concurrentMem = join(tmp, "mem-concurrent");
    const fixture = fileURLToPath(new URL("./fixtures/cross-process-import.ts", import.meta.url));
    const workers = Array.from({ length: 6 }, () => Bun.spawn({
      cmd: [process.execPath, fixture, concurrentMem, root],
      stdout: "pipe",
      stderr: "pipe",
    }));
    expect(await Promise.all(workers.map((worker) => worker.exited))).toEqual([0, 0, 0, 0, 0, 0]);
    const target = join(concurrentMem, "projects", "myproj", "MEMORY.md");
    const content = await fs.readFile(target, "utf8");
    expect((content.match(/\[AGENTS\.md import\]/g) ?? []).length).toBe(2);
    expect((content.match(/imported-from: agents_md/g) ?? []).length).toBe(1);
  });

  test("dryRun writes nothing", async () => {
    const freshMem = join(tmp, "mem-dry");
    const res = await store.importAgentsMd(freshMem, root, { dryRun: true });
    expect(res.total).toBe(2);
    await expect(fs.readdir(freshMem)).rejects.toThrow();
  });

  test("missing AGENTS.md returns friendly error", async () => {
    const res = await store.importAgentsMd(memDir, join(tmp, "noproj"));
    expect(res.log.some((l) => l.includes("no AGENTS.md"))).toBe(true);
    expect(res.total).toBe(0);
  });

  test("## headers without space (##标题) are parsed too", async () => {
    const root2 = join(tmp, "compact-proj");
    await fs.mkdir(root2, { recursive: true });
    await fs.writeFile(
      join(root2, "AGENTS.md"),
      ["# Compact", "", "##Architecture", "Single section, no space.", "##Testing", "Run tests."].join("\n"),
      "utf8",
    );
    const freshMem = join(tmp, "mem-compact");
    const res = await store.importAgentsMd(freshMem, root2);
    expect(res.total).toBe(2);
    const content = await fs.readFile(join(freshMem, "projects", "compact-proj", "MEMORY.md"), "utf8");
    expect(content).toContain("[AGENTS.md import] Architecture");
    expect(content).toContain("[AGENTS.md import] Testing");
  });
});
