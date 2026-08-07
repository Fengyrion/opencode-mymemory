/**
 * bm25.ts — 轻量 BM25 检索（v2 item 7'，替代 qmd 方案）
 *
 * 纯 TS、零外部依赖、离线、跨平台无风险：
 *  - 分词：拉丁词 [a-z0-9_]+ 小写；CJK（[\u4e00-\u9fff] 连续段）bigram，单字兜底
 *  - 标准 BM25：k1=1.5, b=0.75；倒排索引按文件懒构建 + 文件指纹失效重建
 *  - 查询零分或索引为空时由调用方回退子串匹配
 */

export interface Bm25Doc {
  id: string;
  text: string;
}

export interface Bm25Index {
  docs: Bm25Doc[];
  docFreq: Map<string, number>;
  postings: Map<string, Array<{ docIdx: number; frequency: number }>>;
  docLen: number[];
  avgLen: number;
  idf: Map<string, number>;
  k1: number;
  b: number;
}

export const BM25_K1 = 1.5;
export const BM25_B = 0.75;

/** 分词：拉丁词（不区分大小写）+ CJK bigram（互斥正则，无重叠）。正则每次调用新建，避免 /g lastIndex 串扰 */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  const latin = /[a-z0-9_]+/gi;
  const cjkRun = /[\u4e00-\u9fff]+/g;
  let m: RegExpExecArray | null;
  while ((m = latin.exec(text))) tokens.push(m[0].toLowerCase());
  while ((m = cjkRun.exec(text))) {
    const run = m[0];
    if (run.length === 1) {
      tokens.push(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2));
  }
  return tokens;
}

/** 构建 BM25 索引（文档文本分词计数 + 文档频率 + IDF） */
export function buildIndex(docs: Bm25Doc[], k1 = BM25_K1, b = BM25_B): Bm25Index {
  const docLen: number[] = [];
  const docFreq = new Map<string, number>();
  const postings = new Map<string, Array<{ docIdx: number; frequency: number }>>();
  let totalLen = 0;

  for (let docIdx = 0; docIdx < docs.length; docIdx++) {
    const doc = docs[docIdx];
    const tokens = tokenize(doc.text);
    docLen.push(tokens.length);
    totalLen += tokens.length;
    const frequencies = new Map<string, number>();
    for (const term of tokens) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    for (const [term, frequency] of frequencies) {
      docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
      const list = postings.get(term) ?? [];
      list.push({ docIdx, frequency });
      postings.set(term, list);
    }
  }

  const avgLen = docs.length ? totalLen / docs.length : 0;
  const idf = new Map<string, number>();
  const n = docs.length;
  for (const [term, df] of docFreq) {
    // BM25 平滑 IDF：ln(1 + (N - df + 0.5) / (df + 0.5))
    idf.set(term, Math.log(1 + (n - df + 0.5) / (df + 0.5)));
  }

  return { docs, docFreq, postings, docLen, avgLen, idf, k1, b };
}

/** 检索 topK：只遍历查询词的倒排 posting，不在每次查询时重新分词全部文档。 */
export function searchIndex(index: Bm25Index, query: string, topK = 10): Array<{ id: string; score: number }> {
  if (!index.docs.length) return [];
  const queryTerms = tokenize(query);
  if (!queryTerms.length) return [];
  const queryFrequency = new Map<string, number>();
  for (const term of queryTerms) queryFrequency.set(term, (queryFrequency.get(term) ?? 0) + 1);
  const scores = new Map<number, number>();
  for (const [term, queryCount] of queryFrequency) {
    const idf = index.idf.get(term) ?? 0;
    if (idf <= 0) continue;
    for (const posting of index.postings.get(term) ?? []) {
      const len = index.docLen[posting.docIdx] ?? 0;
      const denom = posting.frequency + index.k1 * (1 - index.b + index.b * (len / (index.avgLen || 1)));
      const contribution = queryCount * idf * ((posting.frequency * (index.k1 + 1)) / denom);
      scores.set(posting.docIdx, (scores.get(posting.docIdx) ?? 0) + contribution);
    }
  }
  const scored = [...scores]
    .filter(([, score]) => score > 0)
    .map(([docIdx, score]) => ({ id: index.docs[docIdx].id, score }));
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}
