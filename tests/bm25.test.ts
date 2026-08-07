import { test, expect, describe } from "bun:test";
import { tokenize, buildIndex, searchIndex, BM25_K1, BM25_B } from "../src/bm25";

describe("bm25: tokenize (v2 item 7')", () => {
  test("CJK runs become bigrams", () => {
    expect(tokenize("股票分析")).toEqual(["股票", "票分", "分析"]);
  });
  test("single CJK char kept as-is", () => {
    expect(tokenize("股")).toEqual(["股"]);
  });
  test("latin words lowercased and split (underscore is word-internal)", () => {
    expect(tokenize("AKShare API_v2")).toEqual(["akshare", "api_v2"]);
  });
  test("mixed CJK + latin", () => {
    const tokens = tokenize("MACD参数 用12/26/9");
    expect(tokens).toContain("macd");
    expect(tokens).toContain("12");
    expect(tokens).toContain("参数");
  });
  test("empty input yields no tokens", () => {
    expect(tokenize("  \n ")).toEqual([]);
  });
});

describe("bm25: buildIndex + searchIndex", () => {
  const docs = [
    { id: "d1", text: "股票数据接口封装前核对 akshare 版本接口名，调用加异常兜底和重试" },
    { id: "d2", text: "MACD 参数用 12/26/9 默认值，均线用 20/60，参数可配置不写死" },
    { id: "d3", text: "个股分析报告固定格式：结论→依据→风险提示，结论必须给买卖建议" },
    { id: "d4", text: "今天天气不错，去公园散步，买了一杯咖啡，和记忆完全无关" },
  ];

  test("avgLen computed", () => {
    const index = buildIndex(docs);
    expect(index.avgLen).toBeGreaterThan(0);
    expect(index.docLen).toHaveLength(4);
    expect(index.k1).toBe(BM25_K1);
    expect(index.b).toBe(BM25_B);
  });

  test("relevant entry ranks above noise for CJK query", () => {
    const index = buildIndex(docs);
    const ranked = searchIndex(index, "报告格式 买卖建议", 4);
    expect(ranked.length).toBeGreaterThan(0);
    expect(ranked[0].id).toBe("d3");
  });

  test("relevant entry ranks above noise for latin query", () => {
    const index = buildIndex(docs);
    const ranked = searchIndex(index, "akshare 接口 兜底", 4);
    expect(ranked[0].id).toBe("d1");
  });

  test("topK limits results and no zero-score docs", () => {
    const index = buildIndex(docs);
    const ranked = searchIndex(index, "接口", 1);
    expect(ranked.length).toBe(1);
    const none = searchIndex(index, "天气", 10);
    expect(none.length).toBe(1); // 只有 d4 命中
    expect(none[0].id).toBe("d4");
    const unrelated = searchIndex(index, "量子纠缠", 10);
    expect(unrelated.length).toBe(0);
  });

  test("empty corpus / empty query return []", () => {
    const empty = buildIndex([]);
    expect(searchIndex(empty, "x", 10)).toEqual([]);
    const index = buildIndex(docs);
    expect(searchIndex(index, "   ", 10)).toEqual([]);
  });

  test("partial overlap ranks above no overlap", () => {
    const index = buildIndex([
      { id: "a", text: "数据层统一封装 akshare 接口" },
      { id: "b", text: "今晚吃火锅，明天看球赛" },
    ]);
    const ranked = searchIndex(index, "数据层封装", 2);
    expect(ranked[0].id).toBe("a");
  });
});
