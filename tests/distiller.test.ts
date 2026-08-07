import { test, expect, describe, afterAll } from "bun:test";
import * as distiller from "../src/distiller";

describe("distiller: extractJson", () => {
  test("strips code fence", () => {
    expect(distiller.extractJson("```json\n[{\"a\":1}]\n```")).toBe('[{"a":1}]');
  });
  test("skips preamble noise", () => {
    expect(distiller.extractJson('Here you go:\n[{"a":1}]')).toBe('[{"a":1}]');
  });
  test("handles nested braces", () => {
    expect(distiller.extractJson('{"a":{"b":[1,2]},"c":3} tail')).toBe('{"a":{"b":[1,2]},"c":3}');
  });
  test("returns empty on no json", () => {
    expect(distiller.extractJson("nothing here")).toBe("");
  });
});

describe("distiller: endpoint safety", () => {
  test("requires HTTPS except loopback development", () => {
    expect(distiller.isSafeBaseUrl("https://example.com/v1")).toBe(true);
    expect(distiller.isSafeBaseUrl("http://localhost:8080/v1")).toBe(true);
    expect(distiller.isSafeBaseUrl("http://127.0.0.1:8080/v1")).toBe(true);
    expect(distiller.isSafeBaseUrl("http://remote.example/v1")).toBe(false);
    expect(distiller.isSafeBaseUrl("https://user:password@example.com/v1")).toBe(false);
    expect(distiller.isSafeBaseUrl("https://example.com/v1?key=secret")).toBe(false);
    expect(distiller.isSafeBaseUrl("https://example.com/v1#fragment")).toBe(false);
    expect(distiller.isSafeBaseUrl("not-a-url")).toBe(false);
  });
});

describe("distiller: parseCandidates", () => {
  test("parses and filters invalid items", () => {
    const cands = distiller.parseCandidates(
      '[{"type":"work_fact","scope":"project","priority":90,"content":"x"},{"type":"bogus","scope":"x","priority":1,"content":"y"}]',
    );
    expect(cands).not.toBeNull();
    expect(cands!.length).toBe(1);
    expect(cands![0].type).toBe("work_fact");
  });
  test("returns null on bad json", () => {
    expect(distiller.parseCandidates("not json")).toBeNull();
  });
  test("rejects non-array", () => {
    expect(distiller.parseCandidates('{"a":1}')).toBeNull();
  });
});

describe("distiller: parseDecisions", () => {
  test("parses new/update/skip", () => {
    const decs = distiller.parseDecisions(
      '[{"candidate_index":0,"action":"new"},{"candidate_index":1,"action":"update","target_id":"a1","merged_content":"z"}]',
    );
    expect(decs).not.toBeNull();
    expect(decs!.length).toBe(2);
    expect(decs![1].action).toBe("update");
  });
  test("filters invalid action", () => {
    expect(distiller.parseDecisions('[{"candidate_index":0,"action":"bogus"}]')).toEqual([]);
  });
  test("rejects fractional indexes and non-string update payloads", () => {
    expect(distiller.parseDecisions('[{"candidate_index":0.5,"action":"new"},{"candidate_index":0,"action":"update","merged_content":42}]'))
      .toEqual([]);
  });
});

describe("distiller: bounded maintenance prompts", () => {
  test("archive, profile, skill, and digest builders cap worst-case input", () => {
    const entries = Array.from({ length: 250 }, (_, i) => ({
      id: `id${String(i).padStart(4, "0")}`,
      date: "2026-08-06",
      content: `entry-${i}-` + "x".repeat(5_000),
    }));
    const archive = distiller.buildArchiveSelectPrompt(entries);
    expect(archive).toContain("id0099");
    expect(archive).not.toContain("id0100");
    const profile = distiller.buildProfileAggregatePrompt(entries, entries);
    expect(profile).not.toContain("id0049");
    expect(profile).toContain("id0050");
    const skills = distiller.buildSkillDetectPrompt(entries);
    expect(skills).not.toContain("id0149");
    expect(skills).toContain("id0150");
    const digest = distiller.buildArchiveDigestPrompt(entries.slice(0, 1));
    expect(digest.length).toBeLessThan(2_200);
  });
});

describe("distiller: segmented extraction (v2 item 4)", () => {
  const origFetch = globalThis.fetch;
  afterAll(() => {
    globalThis.fetch = origFetch;
  });

  /** 安装 fetch mock：按调用序返回 handler(callIndex, conversation) 生成的内容；记录每次请求体 */
  function installLLMMock(handler: (callIndex: number, conversation: string) => string): { calls: string[] } {
    const calls: string[] = [];
    let i = 0;
    globalThis.fetch = (async (_url: unknown, init: unknown) => {
      const body = String((init as { body?: string })?.body ?? "");
      calls.push(body);
      const conv = conversationOf(body);
      const content = handler(i, conv);
      i++;
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
    return { calls };
  }

  function conversationOf(body: string): string {
    const parsed = JSON.parse(body) as { messages?: Array<{ role?: string; content?: string }> };
    const user = parsed.messages?.find((m) => m.role === "user");
    const m = user?.content?.match(/<conversation>([\s\S]*?)<\/conversation>/);
    return m ? m[1] : "";
  }

  const creds = { baseUrl: "http://mock", apiKey: "k", model: "m" };

  test("<=30K passes through with a single LLM call", async () => {
    const mock = installLLMMock(() => '[{"type":"work_fact","scope":"project","priority":90,"content":"one"}]');
    const text = "u".repeat(distiller.DISTILL_MAX_CHARS);
    const out = await distiller.extractMemoriesSegmented(creds, text);
    expect(out).toHaveLength(1);
    expect(mock.calls).toHaveLength(1);
    expect(conversationOf(mock.calls[0]).trim()).toBe(text); // prompt 自带换行包裹
  });

  test("just over threshold splits into 2 segments", async () => {
    const mock = installLLMMock((i) =>
      `[{"type":"work_fact","scope":"project","priority":90,"content":"seg${i}"}]`,
    );
    const text = "u".repeat(distiller.DISTILL_MAX_CHARS + 1);
    const out = await distiller.extractMemoriesSegmented(creds, text);
    expect(out).toHaveLength(2);
    expect(mock.calls).toHaveLength(2);
    // 段2 从 段长-重叠 处开始（重叠 2500 防上下文断裂）
    const seg2 = conversationOf(mock.calls[1]);
    expect(seg2.trim()).toBe(text.slice(distiller.SEGMENT_CHARS - distiller.SEGMENT_OVERLAP));
    expect(seg2.length).toBeLessThanOrEqual(distiller.SEGMENT_CHARS + 2);
  });

  test("segment failure is isolated (content-fingerprint mock, concurrency-safe)", async () => {
    // 文本用 a-z 周期模式：段起点可辨识（0→'a'，22500→'k'，45000→'u'，67500→'e'）
    // 对起点字符为 'k' 的段返回坏 JSON（含重试）→ 其余段候选保留
    const mock = installLLMMock((_i, conv) => {
      const first = conv.trim().charAt(0);
      if (first === "k") return "not json at all";
      return `[{"type":"work_fact","scope":"project","priority":90,"content":"cand-${first}"}]`;
    });
    const text = Array.from({ length: 70_000 }, (_, idx) => String.fromCharCode(97 + (idx % 26))).join("");
    const out = await distiller.extractMemoriesSegmented(creds, text);
    const contents = out.map((c) => c.content).join(",");
    expect(contents).toContain("cand-a");
    expect(contents).toContain("cand-u");
    expect(contents).toContain("cand-e");
    expect(contents).not.toContain("cand-k");
    expect(mock.calls.length).toBe(5); // 3 段成功 ×1 + 1 段失败 ×2（含重试）
  });

  test("merged candidates sorted by priority desc and capped at 10", async () => {
    // 4 段 × 3 候选 = 12 → 截断至 MAX_JUDGE_CANDIDATES(10)
    installLLMMock(() =>
      JSON.stringify([
        { type: "work_fact", scope: "project", priority: 85, content: "c85" },
        { type: "work_fact", scope: "project", priority: 95, content: "c95" },
        { type: "work_fact", scope: "project", priority: 75, content: "c75" },
      ]),
    );
    const text = "u".repeat(90_000); // 4 段
    const out = await distiller.extractMemoriesSegmented(creds, text);
    expect(out).toHaveLength(distiller.MAX_JUDGE_CANDIDATES);
    expect(out[0].priority).toBe(95);
    for (let i = 1; i < out.length; i++) {
      expect(out[i - 1].priority).toBeGreaterThanOrEqual(out[i].priority);
    }
  });

  test("over-long text truncated to tail cap before segmentation", async () => {
    const mock = installLLMMock(() => '[{"type":"work_fact","scope":"project","priority":90,"content":"x"}]');
    // 210K：前 27500 个 'a' + 后 182500 个 'b'；cap=182500 → 截尾后全是 'b'
    const text = "a".repeat(27_500) + "b".repeat(182_500);
    await distiller.extractMemoriesSegmented(creds, text);
    // 恰好 MAX_SEGMENTS 段，且全部来自尾部窗口（'b'）；末段可能不足 25000
    expect(mock.calls).toHaveLength(distiller.MAX_SEGMENTS);
    for (const body of mock.calls) {
      const conv = conversationOf(body);
      expect(conv.trim().length).toBeLessThanOrEqual(distiller.SEGMENT_CHARS);
      expect(/^b+$/.test(conv.trim())).toBe(true);
    }
  });

  test("constants exported for review", () => {
    expect(distiller.DISTILL_MAX_CHARS).toBe(30_000);
    expect(distiller.SEGMENT_CHARS).toBe(25_000);
    expect(distiller.SEGMENT_OVERLAP).toBe(2_500);
    expect(distiller.MAX_JUDGE_CANDIDATES).toBe(10);
  });
});
