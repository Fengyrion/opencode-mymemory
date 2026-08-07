import { test, expect, describe, afterAll } from "bun:test";
import * as store from "../src/store";
import * as distiller from "../src/distiller";
import { tmpdir } from "os";
import { join } from "path";
import { promises as fs } from "fs";

describe("store: extractEntryBlocks (v2 item 3-B)", () => {
  test("extracts raw blocks preserving timestamp and id", () => {
    const text = [
      "## 决策与约定",
      "<!-- 2026-07-01 10:00:00 [abc12345] -->",
      "#work_fact decision one",
      "second line",
      "",
      "<!-- 2026-07-02 10:00:00 [def67890] -->",
      "#work_task task two",
    ].join("\n");
    const blocks = store.extractEntryBlocks(text);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].id).toBe("abc12345");
    expect(blocks[0].timestamp).toBe("2026-07-01 10:00:00");
    expect(blocks[0].raw).toContain("<!-- 2026-07-01 10:00:00 [abc12345] -->");
    expect(blocks[0].raw).toContain("second line");
  });
});

describe("store: deterministic archive guards", () => {
  const now = Date.parse("2026-08-06T12:00:00");
  const entry = (overrides: Partial<store.ParsedMemoryEntry>): store.ParsedMemoryEntry => ({
    id: "a1",
    raw: "raw",
    content: "#work_fact old background",
    timestamp: "2025-01-01 10:00:00",
    section: store.PROJECT_SECTIONS.background,
    ...overrides,
  });

  test("never archives methods, tasks, unknown dates, or decisions younger than 90 days", () => {
    expect(store.isArchiveEligible(entry({ content: "#work_method SOP" }), now)).toBe(false);
    expect(store.isArchiveEligible(entry({ content: "#work_task unfinished" }), now)).toBe(false);
    expect(store.isArchiveEligible(entry({ timestamp: "" }), now)).toBe(false);
    expect(store.isArchiveEligible(entry({
      section: store.PROJECT_SECTIONS.decisions,
      timestamp: "2026-07-01 10:00:00",
    }), now)).toBe(false);
  });

  test("allows old facts and decisions past the protection window", () => {
    expect(store.isArchiveEligible(entry({}), now)).toBe(true);
    expect(store.isArchiveEligible(entry({ section: store.PROJECT_SECTIONS.decisions }), now)).toBe(true);
  });

  test("never archives the active ARCHIVE.md pointer", () => {
    expect(store.isArchiveEligible(entry({
      content: "#work_fact 早期记忆已归档至 ARCHIVE.md（2026-08-07，2 条）",
    }))).toBe(false);
  });
});

describe("store: removeEntries (v2 item 3-B)", () => {
  const tmp = join(tmpdir(), `mymem-rem-${Date.now()}`);
  const file = join(tmp, "MEMORY.md");
  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  test("removes only targeted ids atomically", async () => {
    await store.appendToSection(file, "## 决策与约定", store.buildEntryBlock("2026-07-01 10:00:00", "#work_fact keep a"));
    await store.appendToSection(file, "## 进度与待办", store.buildEntryBlock("2026-07-01 10:00:01", "#work_task gone b"));
    await store.appendToSection(file, "## 进度与待办", store.buildEntryBlock("2026-07-01 10:00:02", "#work_task keep c"));
    const blocks = store.extractEntryBlocks(await fs.readFile(file, "utf8"));
    const goneId = blocks.find((b) => b.raw.includes("gone b"))!.id;
    const removed = await store.removeEntries(file, [goneId]);
    expect(removed).toBe(1);
    const after = await fs.readFile(file, "utf8");
    expect(after).not.toContain("gone b");
    expect(after).toContain("keep a");
    expect(after).toContain("keep c");
  });

  test("unknown ids return 0 and change nothing", async () => {
    const before = await fs.readFile(file, "utf8");
    expect(await store.removeEntries(file, ["nope1234"])).toBe(0);
    expect(await fs.readFile(file, "utf8")).toBe(before);
  });
});

describe("store: appendToArchive (v2 item 3-B)", () => {
  const tmp = join(tmpdir(), `mymem-arch-${Date.now()}`);
  const file = join(tmp, "ARCHIVE.md");
  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  test("creates month section on first write", async () => {
    await store.appendToArchive(file, "2026-07", "<!-- 2026-07-01 [a] -->\ncontent a\n");
    const content = await fs.readFile(file, "utf8");
    expect(content).toContain("## 2026-07");
    expect(content).toContain("content a");
  });

  test("appends into existing month section; boundary is next '## ' header", async () => {
    await store.appendToArchive(file, "2026-08", "<!-- 2026-08-01 [b] -->\ncontent b\n");
    await store.appendToArchive(file, "2026-07", "<!-- 2026-07-02 [c] -->\ncontent c\n");
    const content = await fs.readFile(file, "utf8");
    const idxJuly = content.indexOf("## 2026-07");
    const idxJulyC = content.indexOf("content c");
    const idxAug = content.indexOf("## 2026-08");
    const idxAugB = content.indexOf("content b");
    // 新 7 月条目插在 7 月节尾（8 月节之前），不落进 8 月节
    expect(idxJuly).toBeGreaterThanOrEqual(0);
    expect(idxJulyC).toBeGreaterThan(idxJuly);
    expect(idxJulyC).toBeLessThan(idxAug);
    expect(idxAugB).toBeGreaterThan(idxAug);
  });

  test("archive parser preserves month boundaries and original project section", async () => {
    const active = store.parseMemoryDocument([
      store.PROJECT_SECTIONS.decisions,
      "<!-- 2025-01-01 10:00:00 [olddec01] -->",
      "#work_fact old decision",
    ].join("\n"))[0];
    const decorated = store.buildArchivedEntryBlock(active);
    const archiveText = [
      "## 2025-01",
      decorated,
      "## 2025-02",
      "<!-- 2025-02-01 10:00:00 [next0001] -->",
      "#work_fact next month",
    ].join("\n");
    const parsed = store.parseMemoryDocument(archiveText);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].section).toBe("## 2025-01");
    expect(store.archivedOriginSection(parsed[0])).toBe(store.PROJECT_SECTIONS.decisions);
    expect(store.stripArchivedOriginMarker(parsed[0].raw)).not.toContain("archived-from-section");

    const structuredFile = join(tmp, "STRUCTURED-ARCHIVE.md");
    await fs.writeFile(structuredFile, archiveText, "utf8");
    expect(await store.removeEntries(structuredFile, ["olddec01"])).toBe(1);
    const after = await fs.readFile(structuredFile, "utf8");
    expect(after).toContain("## 2025-02");
    expect(after).toContain("next month");
  });
});

describe("distiller: handoff structure (v2 item 3-A)", () => {
  test("validateHandoffStructure passes with all four headings", () => {
    const ok = "### Decisions\n- x\n\n### Artifacts\n- y\n\n### Open State\n- z\n\n### Next Steps\n- w";
    expect(distiller.validateHandoffStructure(ok)).toBe(true);
  });
  test("fails when a heading is missing", () => {
    const bad = "### Decisions\n- x\n\n### Next Steps\n- w";
    expect(distiller.validateHandoffStructure(bad)).toBe(false);
  });
});

describe("distiller: archive selection (v2 item 3-B)", () => {
  test("parseArchiveSelection extracts id array", () => {
    expect(distiller.parseArchiveSelection('["a1b2c3d4","e5f6g7h8"]')).toEqual(["a1b2c3d4", "e5f6g7h8"]);
  });
  test("filters invalid entries and returns [] for empty", () => {
    expect(distiller.parseArchiveSelection('["okid1234", 42, null]')).toEqual(["okid1234"]);
    expect(distiller.parseArchiveSelection("[]")).toEqual([]);
  });
  test("returns null on non-array or garbage", () => {
    expect(distiller.parseArchiveSelection('{"a":1}')).toBeNull();
    expect(distiller.parseArchiveSelection("no json")).toBeNull();
  });
});

describe("distiller: loadCompressionConfig", () => {
  const tmp = join(tmpdir(), `mymem-cfg-${Date.now()}`);
  afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  test("defaults: disabled with 12K trigger", async () => {
    const cfg = await distiller.loadCompressionConfig(tmp);
    expect(cfg.enabled).toBe(false);
    expect(cfg.triggerChars).toBe(12_000);
  });
  test("auto-memory.json overrides", async () => {
    await fs.mkdir(tmp, { recursive: true });
    await fs.writeFile(join(tmp, "auto-memory.json"), JSON.stringify({ compression: { enabled: true, triggerChars: 20_000 } }), "utf8");
    const cfg = await distiller.loadCompressionConfig(tmp);
    expect(cfg.enabled).toBe(true);
    expect(cfg.triggerChars).toBe(20_000);
  });
  test("non-numeric triggerChars falls back to 12000", async () => {
    await fs.writeFile(join(tmp, "auto-memory.json"), JSON.stringify({ compression: { triggerChars: "abc" } }), "utf8");
    const cfg = await distiller.loadCompressionConfig(tmp);
    expect(cfg.triggerChars).toBe(12_000);
  });
  test("negative triggerChars falls back to 12000", async () => {
    await fs.writeFile(join(tmp, "auto-memory.json"), JSON.stringify({ compression: { triggerChars: -500 } }), "utf8");
    const cfg = await distiller.loadCompressionConfig(tmp);
    expect(cfg.triggerChars).toBe(12_000);
  });
});

describe("distiller: handoff LLM with mock (v2 item 3-A)", () => {
  const origFetch = globalThis.fetch;
  afterAll(() => {
    globalThis.fetch = origFetch;
  });

  function installMock(contents: string[]): { n: number } {
    const state = { n: 0 };
    globalThis.fetch = (async () => {
      const c = contents[state.n % contents.length];
      state.n++;
      return new Response(JSON.stringify({ choices: [{ message: { content: c } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    return state;
  }

  const creds = { baseUrl: "http://mock", apiKey: "k", model: "m" };
  const good = "### Decisions\n- d\n\n### Artifacts\n- a\n\n### Open State\n- o\n\n### Next Steps\n- n";
  const bad = "### Decisions\n- d only";

  test("returns structured handoff without retry", async () => {
    const m = installMock([good]);
    const out = await distiller.callHandoffLLM(creds, "conv");
    expect(out).toContain("### Decisions");
    expect(m.n).toBe(1);
  });

  test("retries once on missing structure, then null", async () => {
    const m = installMock([bad, bad]);
    expect(await distiller.callHandoffLLM(creds, "conv")).toBeNull();
    expect(m.n).toBe(2);
  });

  test("second attempt valid after first missing structure", async () => {
    const m = installMock([bad, good]);
    const out = await distiller.callHandoffLLM(creds, "conv");
    expect(out).toContain("### Next Steps");
    expect(m.n).toBe(2);
  });
});

describe("distiller: archive select LLM with mock (v2 item 3-B)", () => {
  const origFetch = globalThis.fetch;
  afterAll(() => {
    globalThis.fetch = origFetch;
  });

  const creds = { baseUrl: "http://mock", apiKey: "k", model: "m" };

  test("returns parsed ids", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '["id000001","id000002"]' } }] }), { status: 200 })) as unknown as typeof fetch;
    const out = await distiller.callArchiveSelect(creds, [{ id: "id000001", content: "x" }, { id: "id000002", content: "y" }]);
    expect(out).toEqual(["id000001", "id000002"]);
  });

  test("returns null on LLM failure", async () => {
    globalThis.fetch = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
    expect(await distiller.callArchiveSelect(creds, [{ id: "id000001", content: "x" }])).toBeNull();
  });
});
