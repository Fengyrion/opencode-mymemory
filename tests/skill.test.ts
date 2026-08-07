import { test, expect, describe, afterAll } from "bun:test";
import * as store from "../src/store";
import * as distiller from "../src/distiller";
import { tmpdir } from "os";
import { join } from "path";
import { promises as fs } from "fs";

describe("store: skill registry (v2 item 2)", () => {
  const tmp = join(tmpdir(), `mymem-skill-${Date.now()}`);
  const regFile = join(tmp, "skills-registry.json");
  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  test("missing registry returns empty", async () => {
    const reg = await store.readSkillRegistry(regFile);
    expect(reg.skills).toEqual([]);
  });

  test("round-trip write/read", async () => {
    await store.writeSkillRegistry(regFile, {
      skills: [{ name: "my-skill", path: "/x/SKILL.md", promotedAt: "2026-08-06T00:00:00Z", sourceEntryIds: ["a1"], status: "active" }],
    });
    const reg = await store.readSkillRegistry(regFile);
    expect(reg.skills).toHaveLength(1);
    expect(reg.skills[0].name).toBe("my-skill");
  });

  test("corrupted registry throws (no silent clobber)", async () => {
    await fs.writeFile(regFile, "{ not json", "utf8");
    await expect(store.readSkillRegistry(regFile)).rejects.toThrow();
  });

  test("parseable registry with an invalid schema also throws", async () => {
    await fs.writeFile(regFile, JSON.stringify({ skills: [{ name: "partial-only" }] }), "utf8");
    await expect(store.readSkillRegistry(regFile)).rejects.toThrow(/schema/);
  });
});

describe("store: SKILL.md build + validation (v2 item 2)", () => {
  test("buildSkillFile produces parseable frontmatter with provenance", () => {
    const content = store.buildSkillFile("stock-report-format", "报告三段式", "1. 结论\n2. 依据\n3. 风险", ["wm1", "wm2"]);
    expect(store.validateSkillFrontmatter(content)).toBe(true);
    expect(content).toContain("---");
    expect(content).toContain('name: "stock-report-format"');
    expect(content).toContain("promoted-from: wm1,wm2");
  });
  test("OpenCode skill names enforce length and single-hyphen grammar", () => {
    expect(store.isValidSkillName("stock-report-format")).toBe(true);
    expect(store.isValidSkillName("stock--report")).toBe(false);
    expect(store.isValidSkillName("-stock")).toBe(false);
    expect(store.isValidSkillName("a".repeat(65))).toBe(false);
  });

  test("validateSkillFrontmatter rejects malformed files", () => {
    expect(store.validateSkillFrontmatter("no frontmatter at all\ncontent")).toBe(false);
    expect(store.validateSkillFrontmatter("---\ndescription: only\n---")).toBe(false); // 缺 name
    expect(store.validateSkillFrontmatter("---\nname: x\ndescription: y")).toBe(false); // 未闭合
  });
});

describe("distiller: parseSkillCandidates (v2 item 2)", () => {
  test("parses valid candidates and filters invalid names", () => {
    const out = distiller.parseSkillCandidates(
      JSON.stringify([
        { name: "stock-report-format", description: "d", body: "b".repeat(120), evidence_ids: ["wm1"], reuse_count: 2 },
        { name: "Bad Name!", description: "d", body: "b" },
        { name: "ok-name", description: "d", body: "" },
        { name: "bad-evidence", description: "d", body: "b".repeat(120), evidence_ids: "wm1" },
      ]),
    );
    expect(out).not.toBeNull();
    expect(out!.length).toBe(1);
    expect(out![0].name).toBe("stock-report-format");
  });

  test("null on non-array or garbage", () => {
    expect(distiller.parseSkillCandidates('{"a":1}')).toBeNull();
    expect(distiller.parseSkillCandidates("nope")).toBeNull();
  });
});
