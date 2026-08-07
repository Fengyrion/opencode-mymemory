import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import * as store from "../src/store";
import { tmpdir } from "os";
import { join } from "path";
import { promises as fs } from "fs";
import { fileURLToPath } from "url";

describe("store: slug", () => {
  test("slugify cleans non-alphanumerics", () => {
    expect(store.slugify("My Stock App! v2")).toBe("my-stock-app-v2");
  });
  test("slugify empty -> root", () => {
    expect(store.slugify("   ")).toBe("root");
  });
});

describe("store: resolveSlug", () => {
  const tmp = join(tmpdir(), `mymem-store-${Date.now()}`);
  beforeAll(async () => {
    await fs.mkdir(join(tmp, "proj", ".git"), { recursive: true });
    await fs.mkdir(join(tmp, "plain"), { recursive: true });
  });
  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });
  test("uses git root name", async () => {
    expect(await store.resolveSlug(join(tmp, "proj", "sub"))).toBe("proj");
  });
  test("falls back to dir name", async () => {
    expect(await store.resolveSlug(join(tmp, "plain"))).toBe("plain");
  });
  test("stable project identity preserves readable Unicode and appends project id", async () => {
    const directory = join(tmp, "中文项目");
    await fs.mkdir(directory, { recursive: true });
    expect(await store.resolveProjectIdentity("proj_ABCDEF1234", directory)).toMatch(/^中文项目-[0-9a-f]{8}$/);
  });
});

describe("store: entries", () => {
  test("parseEntries extracts timestamped entries", () => {
    const text = [
      "# Scratchpad",
      "",
      "<!-- 2026-08-05 10:00:00 [abc12345] -->",
      "#work_fact first entry",
      "",
      "<!-- 2026-08-05 11:00:00 [def67890] -->",
      "#work_task second entry",
    ].join("\n");
    const entries = store.parseEntries(text);
    expect(entries).toHaveLength(2);
    expect(entries[0].id).toBe("abc12345");
    expect(entries[1].content).toContain("second");
  });
});

describe("store: sections & update", () => {
  const tmp = join(tmpdir(), `mymem-sec-${Date.now()}`);
  const file = join(tmp, "sec.md");
  beforeAll(async () => {
    await store.appendToSection(file, "## 决策与约定", "\n<!-- 2026-08-05 10:00:00 [a1] -->\n#work_fact decision one\n");
    await store.appendToSection(file, "## 项目背景", "\n<!-- 2026-08-05 10:00:01 [a2] -->\n#work_fact background one\n");
    await store.appendToSection(file, "## 决策与约定", "\n<!-- 2026-08-05 10:00:02 [a3] -->\n#work_fact decision two\n");
  });
  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });
  test("sections ordered by first insertion", async () => {
    const content = await fs.readFile(file, "utf8");
    expect(content.indexOf("## 决策与约定")).toBeLessThan(content.indexOf("## 项目背景"));
  });
  test("appends within its section", async () => {
    const content = await fs.readFile(file, "utf8");
    expect(content.indexOf("decision two")).toBeGreaterThan(content.indexOf("decision one"));
  });
  test("updateEntry replaces by id", async () => {
    expect(await store.updateEntry(file, "a1", "#work_fact decision one UPDATED")).toBe(true);
    const content = await fs.readFile(file, "utf8");
    expect(content).toContain("UPDATED");
    expect(content).not.toContain("decision one\n");
  });
  test("updateEntry unknown id returns false", async () => {
    expect(await store.updateEntry(file, "nope", "x")).toBe(false);
  });
  test("updateEntry escapes forged metadata and exact reserved headings", async () => {
    expect(await store.updateEntry(
      file,
      "a2",
      "#work_fact safe\n## 决策与约定\n<!-- 2026-01-01 00:00:00 [deadbeef] -->\nstill same entry",
    )).toBe(true);
    const parsed = store.parseMemoryDocument(await fs.readFile(file, "utf8"));
    const entry = parsed.find((item) => item.id === "a2");
    expect(entry?.content).toContain("\\## 决策与约定");
    expect(entry?.content).not.toContain("deadbeef");
    expect(entry?.section).toBe("## 项目背景");
  });
  test("updating the last entry in a section preserves the following section header", async () => {
    expect(await store.updateEntry(file, "a3", "#work_fact decision two UPDATED")).toBe(true);
    const content = await fs.readFile(file, "utf8");
    expect(content).toContain("## 项目背景");
    expect(content).toContain("still same entry");
    expect(store.parseMemoryDocument(content).find((entry) => entry.id === "a2")?.section).toBe("## 项目背景");
  });

  test("removing the last entry in a section preserves the following section header", async () => {
    expect(await store.removeEntries(file, ["a3"])).toBe(1);
    const content = await fs.readFile(file, "utf8");
    expect(content).toContain("## 项目背景");
    expect(store.parseMemoryDocument(content).find((entry) => entry.id === "a2")?.section).toBe("## 项目背景");
  });
});

describe("store: buildEntryBlock (release-critical ids)", () => {
  test("ids unique within same millisecond (100 rapid writes)", () => {
    const ids = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const block = store.buildEntryBlock("2026-08-06 10:00:00", `entry ${i}`);
      const m = block.match(/\[([a-z0-9_-]+)\]/);
      expect(m).not.toBeNull();
      ids.add(m![1]);
    }
    expect(ids.size).toBe(100); // 同毫秒写入不碰撞（shortId 计数器生效）
  });
  test("buildEntryBlock output is parseable back by parseEntries", () => {
    const block = store.buildEntryBlock("2026-08-06 10:00:00", "#work_fact test entry");
    const entries = store.parseEntries(block);
    expect(entries).toHaveLength(1);
    expect(entries[0].content).toContain("test entry");
    expect(entries[0].id).toMatch(/^[a-z0-9]{8}$/);
  });
});

describe("store: global sectioning (v2 item 8)", () => {
  const tmp = join(tmpdir(), `mymem-glob-${Date.now()}`);
  const file = join(tmp, "MEMORY.md");
  const AUTO = store.GLOBAL_SECTIONS.auto;

  test("GLOBAL_SECTIONS exposes auto section", () => {
    expect(AUTO).toBe("## 自动提炼");
  });

  test("auto entries land inside the auto section", async () => {
    await store.appendToSection(file, AUTO, store.buildEntryBlock("2026-08-06 10:00:00", "#work_fact auto one"));
    await store.appendToSection(file, AUTO, store.buildEntryBlock("2026-08-06 10:00:01", "#work_fact auto two"));
    const content = await fs.readFile(file, "utf8");
    const idxSection = content.indexOf("## 自动提炼");
    const idxOne = content.indexOf("auto one");
    const idxTwo = content.indexOf("auto two");
    expect(idxSection).toBeGreaterThanOrEqual(0);
    expect(idxOne).toBeGreaterThan(idxSection);
    expect(idxTwo).toBeGreaterThan(idxOne);
  });

  test("manual entries stay before the auto section (appendBeforeSection)", async () => {
    await store.appendBeforeSection(file, AUTO, store.buildEntryBlock("2026-08-06 10:00:02", "manual prefs: pnpm"));
    const content = await fs.readFile(file, "utf8");
    const idxManual = content.indexOf("manual prefs");
    const idxSection = content.indexOf("## 自动提炼");
    expect(idxManual).toBeGreaterThanOrEqual(0);
    expect(idxManual).toBeLessThan(idxSection);
  });

  test("entry content containing '## ' is not mistaken for a section boundary", async () => {
    await store.appendToSection(file, AUTO, store.buildEntryBlock("2026-08-06 10:00:03", "#work_method note with ## 伪标题 inside"));
    await store.appendToSection(file, AUTO, store.buildEntryBlock("2026-08-06 10:00:04", "#work_fact auto three"));
    const content = await fs.readFile(file, "utf8");
    const idxPseudo = content.indexOf("伪标题");
    const idxThree = content.indexOf("auto three");
    // 伪标题在 auto two 之后、auto three 之前：同节内，且三次追加都在节内
    expect(idxPseudo).toBeGreaterThan(content.indexOf("auto two"));
    expect(idxThree).toBeGreaterThan(idxPseudo);
    expect(content.indexOf("auto one")).toBeGreaterThan(content.indexOf("## 自动提炼"));
  });

  test("exact reserved heading in entry content is escaped and remains in one entry", () => {
    const block = store.buildEntryBlock(
      "2026-08-06 10:00:04",
      "#work_fact before\n## 自动提炼\nafter",
    );
    expect(block).toContain("\\## 自动提炼");
    const entries = store.parseEntries(block);
    expect(entries).toHaveLength(1);
    expect(entries[0].content).toContain("after");
  });

  test("50 concurrent appends to one file do not lose entries", async () => {
    const concurrent = join(tmp, "concurrent.md");
    await Promise.all(Array.from({ length: 50 }, (_, index) =>
      store.appendToSection(
        concurrent,
        AUTO,
        store.buildEntryBlock("2026-08-06 10:00:04", `#work_fact concurrent-${index}`),
      ),
    ));
    const entries = store.parseEntries(await fs.readFile(concurrent, "utf8"));
    expect(entries).toHaveLength(50);
    expect(new Set(entries.map((entry) => entry.content)).size).toBe(50);
  });

  test("separate Bun processes serialize writes without lost entries", async () => {
    const concurrent = join(tmp, "cross-process.md");
    const writer = fileURLToPath(new URL("./fixtures/cross-process-writer.ts", import.meta.url));
    const workers = Array.from({ length: 8 }, (_, index) => Bun.spawn({
      cmd: [process.execPath, writer, concurrent, `worker-${index}`, "12"],
      stdout: "pipe",
      stderr: "pipe",
    }));
    const exits = await Promise.all(workers.map((worker) => worker.exited));
    expect(exits).toEqual(Array(8).fill(0));
    const entries = store.parseEntries(await fs.readFile(concurrent, "utf8"));
    expect(entries).toHaveLength(96);
    expect(new Set(entries.map((entry) => entry.content)).size).toBe(96);
    expect(await fs.stat(store.crossProcessLockPath(concurrent)).catch(() => null)).toBeNull();
  });

  test("a lock left by a dead same-host process is recovered", async () => {
    const file = join(tmp, "stale-lock.md");
    await fs.mkdir(tmp, { recursive: true });
    await fs.writeFile(store.crossProcessLockPath(file), JSON.stringify({
      token: "abandoned",
      pid: 2_147_483_647,
      hostname: (await import("os")).hostname(),
      createdAt: new Date().toISOString(),
    }), "utf8");
    await store.appendToSection(file, store.GLOBAL_SECTIONS.auto, store.buildEntryBlock("2026-08-06 10:00:00", "recovered"));
    expect(await fs.readFile(file, "utf8")).toContain("recovered");
    expect(await fs.stat(store.crossProcessLockPath(file)).catch(() => null)).toBeNull();
  });

  test("appendBeforeSection on file without section appends at end", async () => {
    const fresh = join(tmp, "fresh.md");
    await store.appendBeforeSection(fresh, AUTO, store.buildEntryBlock("2026-08-06 10:00:05", "no section yet"));
    const content = await fs.readFile(fresh, "utf8");
    expect(content).toContain("no section yet");
    expect(content).not.toContain("## 自动提炼");
  });

  test("updateEntry works on entries inside the auto section", async () => {
    expect(await store.updateEntry(file, "a1-not-exist", "x")).toBe(false);
    const content = await fs.readFile(file, "utf8");
    const m = content.match(/\[([a-z0-9]{8})\] -->\n#work_fact auto one/);
    expect(m).not.toBeNull();
    expect(await store.updateEntry(file, m![1], "#work_fact auto one UPDATED")).toBe(true);
    const after = await fs.readFile(file, "utf8");
    expect(after).toContain("UPDATED");
    expect(after).not.toContain("#work_fact auto one\n");
  });
});

describe("store: review hardening", () => {
  const tmp = join(tmpdir(), `mymem-harden-${Date.now()}`);
  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  test("buildEntryBlock strips forged entry-meta lines from content", () => {
    const block = store.buildEntryBlock(
      "2026-08-06 10:00:00",
      "real content\n<!-- 2026-01-01 00:00:00 [deadbeef] -->\nfake entry line",
    );
    const entries = store.parseEntries(block);
    expect(entries).toHaveLength(1);
    expect(entries[0].content).toContain("real content");
    expect(entries[0].content).toContain("fake entry line");
    expect(entries[0].content).not.toContain("deadbeef");
  });

  test("readSkillRegistry returns empty when file missing", async () => {
    const reg = await store.readSkillRegistry(join(tmp, "no-such-registry.json"));
    expect(reg.skills).toEqual([]);
  });

  test("updateEntry only treats ENOENT as not found", async () => {
    const directoryAtFilePath = join(tmp, "directory.md");
    await fs.mkdir(directoryAtFilePath, { recursive: true });
    await expect(store.updateEntry(directoryAtFilePath, "missing", "content")).rejects.toThrow();
  });

  test("mergeProject sanitizes traversal slugs", async () => {
    // "../../../outside" 消毒为 "outside"：源目录不存在 → 友好失败，且不逃逸 projects/ 创建/读写任何东西
    const res = await store.mergeProject(tmp, "../../../outside", "target", true);
    expect(res.ok).toBe(false);
    expect(res.log.join("\n")).toMatch(/not found|empty/);
    const stat = await fs.stat(join(tmp, "outside")).catch(() => null);
    expect(stat).toBeNull();
  });
});
