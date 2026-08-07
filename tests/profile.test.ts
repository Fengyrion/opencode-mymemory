import { test, expect, describe, afterAll } from "bun:test";
import * as store from "../src/store";
import * as distiller from "../src/distiller";
import { tmpdir } from "os";
import { join } from "path";
import { promises as fs } from "fs";

const PREF = "## 偏好";
const HABIT = "## 习惯与工作方式";

describe("store: applyProfileActions (v2 item 1)", () => {
  const tmp = join(tmpdir(), `mymem-profile-${Date.now()}`);
  const file = join(tmp, "PROFILE.md");
  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  // 全局条目：两条不同日期证据 + 一条同日证据 + 一条无日期
  const blocks = [
    { id: "g0000001", raw: "<!-- 2026-07-01 10:00:00 [g0000001] -->\n#work_fact pref a", timestamp: "2026-07-01 10:00:00" },
    { id: "g0000002", raw: "<!-- 2026-07-02 10:00:00 [g0000002] -->\n#work_fact pref a again", timestamp: "2026-07-02 10:00:00" },
    { id: "g0000003", raw: "<!-- 2026-07-02 10:00:01 [g0000003] -->\n#work_fact pref a same-day", timestamp: "2026-07-02 10:00:01" },
    { id: "g0000004", raw: "<!-- 2026-07-03 10:00:00 [g0000004] -->\n#work_fact pref b", timestamp: "2026-07-03 10:00:00" },
  ] as store.EntryBlock[];

  test("add requires evidence from 2 different dates; same-day rejected", async () => {
    const applied = await store.applyProfileActions(
      file,
      blocks,
      [
        // 同日两条证据（g2/g3）→ 拒绝
        { action: "add", section: PREF, content: "pref same-day only", evidence_ids: ["g0000002", "g0000003"] },
        // 跨日证据（g1/g2）→ 通过
        { action: "add", section: PREF, content: "pref cross-day", evidence_ids: ["g0000001", "g0000002"] },
        // 单条证据 → 拒绝
        { action: "add", section: PREF, content: "pref single", evidence_ids: ["g0000004"] },
      ],
      5,
      "2026-08-06 10:00:00",
    );
    expect(applied).toBe(1);
    const content = await fs.readFile(file, "utf8");
    expect(content).toContain("pref cross-day");
    expect(content).not.toContain("pref same-day only");
    expect(content).not.toContain("pref single");
  });

  test("sections outside whitelist ignored", async () => {
    const applied = await store.applyProfileActions(
      file,
      blocks,
      [{ action: "add", section: "## 非法节", content: "nope", evidence_ids: ["g0000001", "g0000002"] }],
      5,
      "2026-08-06 10:00:00",
    );
    expect(applied).toBe(0);
  });

  test("update requires existing target and replaces content", async () => {
    const applied = await store.applyProfileActions(
      file,
      blocks,
      [{ action: "update", section: PREF, target_id: "deadbeef", content: "should not land", evidence_ids: ["g0000004"] }],
      5,
      "2026-08-06 10:00:00",
    );
    expect(applied).toBe(0); // target 不存在
    const content = await fs.readFile(file, "utf8");
    expect(content).not.toContain("should not land");
  });

  test("update requires evidence newer than the profile entry", async () => {
    const updateFile = join(tmp, "PROFILE-update.md");
    await store.appendToSection(
      updateFile,
      PREF,
      "\n<!-- 2026-08-01 10:00:00 [profile1] -->\nold preference\n",
    );
    const rejected = await store.applyProfileActions(
      updateFile,
      blocks,
      [{ action: "update", section: PREF, target_id: "profile1", content: "must not replace", evidence_ids: ["g0000004"] }],
      5,
      "2026-08-06 10:00:00",
    );
    expect(rejected).toBe(0);
    expect(await fs.readFile(updateFile, "utf8")).toContain("old preference");

    const newer: store.EntryBlock = {
      id: "g-newer",
      raw: "<!-- 2026-08-02 10:00:00 [g-newer] -->\n#work_fact newer evidence",
      timestamp: "2026-08-02 10:00:00",
    };
    const applied = await store.applyProfileActions(
      updateFile,
      [...blocks, newer],
      [{ action: "update", section: PREF, target_id: "profile1", content: "new preference", evidence_ids: ["g-newer"] }],
      5,
      "2026-08-06 10:00:00",
    );
    expect(applied).toBe(1);
    expect(await fs.readFile(updateFile, "utf8")).toContain("new preference");
  });

  test("actions capped at maxActions", async () => {
    const applied = await store.applyProfileActions(
      file,
      blocks,
      [
        { action: "add", section: PREF, content: "cap 1", evidence_ids: ["g0000001", "g0000002"] },
        { action: "add", section: HABIT, content: "cap 2", evidence_ids: ["g0000001", "g0000002"] },
        { action: "add", section: PREF, content: "cap 3", evidence_ids: ["g0000001", "g0000004"] },
      ],
      2,
      "2026-08-06 10:00:00",
    );
    expect(applied).toBe(2);
    const content = await fs.readFile(file, "utf8");
    expect(content).toContain("cap 1");
    expect(content).toContain("cap 2");
    expect(content).not.toContain("cap 3");
  });
});

describe("distiller: parseProfileActions (v2 item 1)", () => {
  test("parses valid add/update/keep", () => {
    const out = distiller.parseProfileActions(
      JSON.stringify([
        { action: "add", section: "## 偏好", content: "pnpm", evidence_ids: ["a1", "a2"] },
        { action: "update", section: "## 习惯与工作方式", target_id: "b1", content: "x" },
        { action: "keep", section: "## 领域与项目关注", target_id: "c1" },
      ]),
    );
    expect(out).not.toBeNull();
    expect(out!.length).toBe(3);
    expect(out![0].action).toBe("add");
  });

  test("filters invalid section and delete-like actions", () => {
    const out = distiller.parseProfileActions(
      JSON.stringify([
        { action: "add", section: "## 偏好", content: "ok", evidence_ids: ["a1", "a2"] },
        { action: "add", section: "## 非法", content: "x" },
        { action: "delete", section: "## 偏好", target_id: "b1" },
      ]),
    );
    expect(out).not.toBeNull();
    expect(out!.length).toBe(1);
  });

  test("null on non-array or garbage", () => {
    expect(distiller.parseProfileActions('{"a":1}')).toBeNull();
    expect(distiller.parseProfileActions("nope")).toBeNull();
  });
});

describe("distiller: loadInjectionConfig (v2 item 6)", () => {
  const tmp = join(tmpdir(), `mymem-inj-${Date.now()}`);
  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  test("defaults codegraphHint off", async () => {
    expect((await distiller.loadInjectionConfig(tmp)).codegraphHint).toBe(false);
  });

  test("auto-memory.json enables it", async () => {
    await fs.mkdir(tmp, { recursive: true });
    await fs.writeFile(join(tmp, "auto-memory.json"), JSON.stringify({ injection: { codegraphHint: true } }), "utf8");
    expect((await distiller.loadInjectionConfig(tmp)).codegraphHint).toBe(true);
  });
});
