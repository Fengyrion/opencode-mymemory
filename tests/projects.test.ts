import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import * as store from "../src/store";
import { tmpdir } from "os";
import { join } from "path";
import { promises as fs } from "fs";

const OLD_TS = new Date(Date.now() - 90 * 86_400_000); // 90 天前 → suspect

describe("store: listProjects (v2 item 9)", () => {
  const tmp = join(tmpdir(), `mymem-proj-${Date.now()}`);
  const memDir = join(tmp, "mem");

  beforeAll(async () => {
    const p1 = store.projectMemoryPath(memDir, "active-proj");
    await store.appendToSection(p1, "## 决策与约定", store.buildEntryBlock("2026-08-06 10:00:00", "#work_fact decision one"));
    await store.appendToSection(p1, "## 进度与待办", store.buildEntryBlock("2026-08-06 10:00:01", "#work_task task one"));
    const p2 = store.projectMemoryPath(memDir, "old-proj");
    await store.appendToSection(p2, "## 项目背景", store.buildEntryBlock("2026-01-01 10:00:00", "#work_fact stale fact"));
    // 把 old-proj 的 mtime 调到 90 天前
    await fs.utimes(p2, OLD_TS, OLD_TS);
  });

  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  test("report lists slugs with entry counts, sorted", async () => {
    const list = await store.listProjects(memDir);
    expect(list.map((p) => p.slug)).toEqual(["active-proj", "old-proj"]);
    const active = list.find((p) => p.slug === "active-proj");
    expect(active?.entries).toBe(2);
    expect(active?.bytes).toBeGreaterThan(0);
    expect(active?.suspect).toBe(false);
  });

  test("stale project (>60d) flagged suspect", async () => {
    const list = await store.listProjects(memDir);
    const old = list.find((p) => p.slug === "old-proj");
    expect(old?.suspect).toBe(true);
  });
});

describe("store: mergeProject (v2 item 9)", () => {
  const tmp = join(tmpdir(), `mymem-merge-${Date.now()}`);
  const memDir = join(tmp, "mem");

  beforeAll(async () => {
    const src = store.projectMemoryPath(memDir, "renamed-proj");
    await store.appendToSection(src, "## 决策与约定", store.buildEntryBlock("2026-07-01 10:00:00", "#work_fact old decision"));
    await store.appendToSection(src, "## 方法与经验", store.buildEntryBlock("2026-07-02 10:00:00", "#work_method old method"));
    const dst = store.projectMemoryPath(memDir, "new-proj");
    await store.appendToSection(dst, "## 决策与约定", store.buildEntryBlock("2026-08-01 10:00:00", "#work_fact existing decision"));
  });

  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  test("merge without confirm returns plan and writes nothing", async () => {
    const res = await store.mergeProject(memDir, "renamed-proj", "new-proj", false);
    expect(res.ok).toBe(false);
    expect(res.log[0]).toContain("confirm=true required");
    const dst = await fs.readFile(store.projectMemoryPath(memDir, "new-proj"), "utf8");
    expect((dst.match(/old decision/g) ?? []).length).toBe(0);
  });

  test("merge moves entries per section, preserving original ids and timestamps", async () => {
    const res = await store.mergeProject(memDir, "renamed-proj", "new-proj", true);
    expect(res.ok).toBe(true);
    expect(res.log[0]).toContain("2 entries moved");
    const dst = await fs.readFile(store.projectMemoryPath(memDir, "new-proj"), "utf8");
    expect(dst).toContain("old decision");
    expect(dst).toContain("old method");
    expect(dst).toContain("<!-- 2026-07-01 10:00:00 ["); // 原时间戳保留
    expect(dst).toContain("existing decision"); // 目标原条目不受影响
    // 方法与经验 节存在
    expect(dst).toContain("## 方法与经验");
  });

  test("source dir archived to recovery (reversible)", async () => {
    const srcDir = join(memDir, "projects", "renamed-proj");
    await expect(fs.stat(srcDir)).rejects.toThrow();
    const recoveryDirs = await fs.readdir(join(memDir, "recovery"));
    expect(recoveryDirs.some((d) => d.startsWith("orphan-merge-"))).toBe(true);
    // 归档内容完整可还原
    const archived = join(memDir, "recovery", recoveryDirs.find((d) => d.startsWith("orphan-merge-"))!, "renamed-proj", "MEMORY.md");
    const content = await fs.readFile(archived, "utf8");
    expect(content).toContain("old decision");
  });

  test("same-slug merge refused", async () => {
    const res = await store.mergeProject(memDir, "new-proj", "new-proj", true);
    expect(res.ok).toBe(false);
    expect(res.log[0]).toContain("same");
  });

  test("missing source returns friendly error", async () => {
    const res = await store.mergeProject(memDir, "ghost-proj", "new-proj", true);
    expect(res.ok).toBe(false);
    expect(res.log[0]).toContain("not found or empty");
  });
});

describe("store: mergeProject retry safety", () => {
  const tmp = join(tmpdir(), `mymem-merge-retry-${Date.now()}`);
  const memDir = join(tmp, "mem");

  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  test("already-copied matching ids are not duplicated on retry", async () => {
    const block = "<!-- 2026-08-01 10:00:00 [retry001] -->\n#work_fact retry-safe merge";
    await store.appendToSection(store.projectMemoryPath(memDir, "source"), store.PROJECT_SECTIONS.background, block);
    await store.appendToSection(store.projectMemoryPath(memDir, "target"), store.PROJECT_SECTIONS.background, block);
    const result = await store.mergeProject(memDir, "source", "target", true);
    expect(result.ok).toBe(true);
    const target = await fs.readFile(store.projectMemoryPath(memDir, "target"), "utf8");
    expect((target.match(/retry-safe merge/g) ?? []).length).toBe(1);
  });

  test("same id with different content aborts without moving source", async () => {
    await store.appendToSection(
      store.projectMemoryPath(memDir, "collision-source"),
      store.PROJECT_SECTIONS.background,
      "<!-- 2026-08-01 10:00:00 [sameid01] -->\n#work_fact source content",
    );
    await store.appendToSection(
      store.projectMemoryPath(memDir, "collision-target"),
      store.PROJECT_SECTIONS.background,
      "<!-- 2026-08-01 10:00:00 [sameid01] -->\n#work_fact different target content",
    );
    const result = await store.mergeProject(memDir, "collision-source", "collision-target", true);
    expect(result.ok).toBe(false);
    expect(result.log[0]).toContain("id collision");
    expect(await fs.readFile(store.projectMemoryPath(memDir, "collision-source"), "utf8")).toContain("source content");
  });
});

describe("store: explicit legacy project migration", () => {
  const migrationMem = join(tmpdir(), `mymem-migration-${Date.now()}`);
  const projectDir = join(migrationMem, "workspace", "同名项目");

  afterAll(async () => {
    await fs.rm(migrationMem, { recursive: true, force: true });
  });

  test("dry-run reports one unambiguous legacy directory without mutating it", async () => {
    const legacySlug = await store.resolveSlug(projectDir);
    await fs.mkdir(join(migrationMem, "projects", legacySlug), { recursive: true });
    await fs.writeFile(join(migrationMem, "projects", legacySlug, "MEMORY.md"), "legacy", "utf8");
    const plan = await store.migrateLegacyProject(migrationMem, "project-one", projectDir, false);
    expect(plan.status).toBe("ready");
    expect(await fs.stat(join(migrationMem, "projects", legacySlug)).then(() => true)).toBe(true);
  });

  test("confirmed migration renames but never merges", async () => {
    const result = await store.migrateLegacyProject(migrationMem, "project-one", projectDir, true);
    expect(result.message).toContain("Migrated");
    expect(await fs.readFile(join(migrationMem, "projects", result.targetSlug, "MEMORY.md"), "utf8")).toBe("legacy");
    expect(await fs.stat(join(migrationMem, "projects", result.legacySlug)).catch(() => null)).toBeNull();
  });

  test("existing target is a conflict and is never auto-merged", async () => {
    const otherDir = join(migrationMem, "workspace", "collision");
    const legacySlug = await store.resolveSlug(otherDir);
    const targetSlug = await store.resolveProjectIdentity("project-two", otherDir);
    await fs.mkdir(join(migrationMem, "projects", legacySlug), { recursive: true });
    await fs.mkdir(join(migrationMem, "projects", targetSlug), { recursive: true });
    const plan = await store.migrateLegacyProject(migrationMem, "project-two", otherDir, true);
    expect(plan.status).toBe("conflict");
    expect(await fs.stat(join(migrationMem, "projects", legacySlug)).then(() => true)).toBe(true);
  });
});
