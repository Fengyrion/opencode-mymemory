/**
 * distiller.ts — 自动记忆提炼管线（opencode-mymemory）
 *
 * 设计移植自 pi-auto-memory（借鉴 TencentDB-Agent-Memory 的 L1 提炼）：
 *  - 提炼调用：会话文本 → 四类工作记忆（work_fact/work_task/work_method/work_artifact）
 *    + priority 评分（<70 丢弃）+ scope（project/global）→ JSON 数组 0~5 条
 *  - 裁决调用：候选 + 现有条目 → 每条 new / update(原位替换) / skip
 *  - 通道：直连 opencode-go 网关（auth.json 凭证），deepseek-v4-flash + thinking disabled
 *    （已实测：JSON 输出稳定，无 reasoning_content）
 *  - 健壮 JSON 解析：剥离 code fence / 前后噪文，传输或解析失败重试一次；有效空数组立即成功
 */

import { homedir } from "os";
import { join } from "path";
import { promises as fs } from "fs";

const OPENCODE_AUTH_FILE = join(homedir(), ".local", "share", "opencode", "auth.json");
export const DEFAULT_BASE_URL = "https://opencode.ai/zen/go/v1";
export const DEFAULT_MODEL = "deepseek-v4-flash";
const TIMEOUT_MS = 120_000;

export interface MemoryCandidate {
  type: "work_fact" | "work_task" | "work_method" | "work_artifact";
  scope: "project" | "global";
  priority: number;
  content: string;
}

export interface JudgeDecision {
  candidate_index: number;
  action: "new" | "update" | "skip";
  target_id?: string;
  merged_content?: string;
}

export interface DistillerConfig {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export interface ExtractionConfig extends DistillerConfig {
  enabled: boolean;
}

/** 从 ~/.opencode-memory/auto-memory.json 读取可选配置覆盖 */
export async function loadDistillerConfig(memDir: string): Promise<DistillerConfig> {
  try {
    const raw = await fs.readFile(join(memDir, "auto-memory.json"), "utf8");
    const cfg = JSON.parse(raw) as { extraction?: DistillerConfig };
    return cfg?.extraction ?? {};
  } catch {
    return {};
  }
}

/** Automatic remote processing is opt-in. Manual memory tools remain local. */
export async function loadExtractionConfig(memDir: string): Promise<ExtractionConfig> {
  const config = await loadDistillerConfig(memDir);
  try {
    const raw = await fs.readFile(join(memDir, "auto-memory.json"), "utf8");
    const parsed = JSON.parse(raw) as { extraction?: { enabled?: unknown } };
    return { ...config, enabled: parsed.extraction?.enabled === true };
  } catch {
    return { ...config, enabled: false };
  }
}

export function isSafeBaseUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return false;
    return url.protocol === "https:" ||
      (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]"));
  } catch {
    return false;
  }
}

/** 解析凭证：配置覆盖 > opencode auth.json 的 opencode-go */
export async function resolveCredentials(memDir: string): Promise<DistillerConfig | null> {
  const override = await loadDistillerConfig(memDir);
  const baseUrl = typeof override.baseUrl === "string" && override.baseUrl.trim()
    ? override.baseUrl.trim().replace(/\/+$/, "")
    : DEFAULT_BASE_URL;
  if (!isSafeBaseUrl(baseUrl)) {
    console.error("[opencode-mymemory] extraction baseUrl rejected: HTTPS is required except for loopback development.");
    return null;
  }

  const configuredKey = typeof override.apiKey === "string" && override.apiKey.trim()
    ? override.apiKey.trim()
    : undefined;
  const model = typeof override.model === "string" && override.model.trim()
    ? override.model.trim()
    : DEFAULT_MODEL;
  if (configuredKey) {
    return { baseUrl, apiKey: configuredKey, model };
  }

  try {
    const raw = await fs.readFile(OPENCODE_AUTH_FILE, "utf8");
    const auth = JSON.parse(raw) as Record<string, { key?: string } | undefined>;
    const key = auth["opencode-go"]?.key;
    if (!key) return null;
    return { baseUrl, apiKey: key, model };
  } catch {
    return null;
  }
}

/* ============================== 健壮 JSON 解析 ============================== */

/** 剥离 code fence / 前后噪文，截取首个 [ 或 { 到匹配闭合 */
export function extractJson(raw: string): string {
  let text = raw.trim();
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");

  const startBracket = text.indexOf("[");
  const startBrace = text.indexOf("{");
  const start = startBracket === -1 ? startBrace : startBrace === -1 ? startBracket : Math.min(startBracket, startBrace);
  if (start === -1) return "";

  const opener = text[start];
  const closer = opener === "[" ? "]" : "}";
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === opener) depth++;
    else if (ch === closer) {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return "";
}

/** 解析提炼输出（候选数组），失败返回 null */
export function parseCandidates(raw: string): MemoryCandidate[] | null {
  const json = extractJson(raw);
  if (!json) return null;
  try {
    const arr = JSON.parse(json);
    if (!Array.isArray(arr)) return null;
    const valid = arr.filter(
      (m): m is MemoryCandidate =>
        m &&
        typeof m === "object" &&
        typeof m.content === "string" &&
        m.content.trim().length > 0 &&
        m.content.length <= 4_000 &&
        typeof m.priority === "number" &&
        Number.isFinite(m.priority) &&
        m.priority >= 0 &&
        m.priority <= 100 &&
        (m.scope === "project" || m.scope === "global") &&
        ["work_fact", "work_task", "work_method", "work_artifact"].includes(m.type),
    );
    return valid;
  } catch {
    return null;
  }
}

/** 解析裁决输出（决策数组），失败返回 null */
export function parseDecisions(raw: string): JudgeDecision[] | null {
  const json = extractJson(raw);
  if (!json) return null;
  try {
    const arr = JSON.parse(json);
    if (!Array.isArray(arr)) return null;
    const valid = arr.filter(
      (d): d is JudgeDecision =>
        d &&
        typeof d === "object" &&
        typeof d.candidate_index === "number" &&
        Number.isInteger(d.candidate_index) &&
        (d.target_id === undefined || typeof d.target_id === "string") &&
        (d.merged_content === undefined || (typeof d.merged_content === "string" && d.merged_content.length <= 4_000)) &&
        (d.action === "new" || d.action === "update" || d.action === "skip"),
    );
    return valid;
  } catch {
    return null;
  }
}

/* ============================== LLM 调用 ============================== */

async function callLLM(creds: DistillerConfig, systemPrompt: string, userPrompt: string): Promise<string | null> {
  try {
    const resp = await fetch(`${creds.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${creds.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: creds.model ?? DEFAULT_MODEL,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        thinking: { type: "disabled" },
        max_tokens: 2000,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!resp.ok) {
      console.error(`[opencode-mymemory] distiller LLM HTTP ${resp.status}`);
      return null;
    }
    const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content?.trim() ?? null;
  } catch (e) {
    console.error(`[opencode-mymemory] distiller LLM failed: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/* ============================== Prompts（移植 pi-auto-memory） ============================== */

export const EXTRACTION_SYSTEM_PROMPT = `You are a memory distiller for a coding-agent session. Extract work memories that have reuse value for FUTURE sessions.

Four types:
- work_fact: project facts / requirements / constraints / decisions
- work_task: todos / follow-ups / next steps
- work_method: SOP / taboos / principles / experience / anti-patterns
- work_artifact: produced documents / modules / assets

Rules:
- priority: 90-100 critical decisions / core requirements / long-term constraints; 70-89 sustained value; BELOW 70 DO NOT OUTPUT.
- scope: "project" (this project only) or "global" (cross-project preferences/methods that apply to any project).
- Never extract: chit-chat, one-off debugging details, one-off commands already visible in context.
- ALWAYS extract: explicit user preferences or taboos.
- Output: JSON array only, 0-5 items: [{"type": "...", "scope": "...", "priority": 80, "content": "one complete self-contained sentence"}]`;

export function buildExtractionPrompt(conversationText: string): string {
  return `<conversation>\n${conversationText}\n</conversation>\nExtract work memories as JSON array.`;
}

export const JUDGE_SYSTEM_PROMPT = `You are a memory judge. Given NEW candidate memories and the EXISTING entries of the target memory file(s), decide for each candidate:
- "new": no duplicate, append as a new entry.
- "update": same topic as an existing entry but the new info is more current/complete -> output that entry's id and the merged replacement content.
- "skip": duplicate or insufficient value.

Rules:
- Progress/status changes should UPDATE the old entry, never stack duplicates.
- Keep existing entries you are not updating unchanged.
- Output: JSON array only, one object per candidate: [{"candidate_index": 0, "action": "new" | "update" | "skip", "target_id": "existing id when update", "merged_content": "full replacement content when update"}]`;

export function buildJudgePrompt(
  candidates: MemoryCandidate[],
  projectEntries: Array<{ id: string; content: string }>,
  globalEntries: Array<{ id: string; content: string }>,
): string {
  const cands = candidates.map((c, i) => `[${i}] ${c.type}/${c.scope}/p${c.priority}: ${c.content}`).join("\n");
  const proj = projectEntries.length
    ? projectEntries.map((e) => `[${e.id}] ${e.content.slice(0, 300)}`).join("\n")
    : "(none)";
  const glob = globalEntries.length
    ? globalEntries.map((e) => `[${e.id}] ${e.content.slice(0, 300)}`).join("\n")
    : "(none)";
  return [
    `<candidates>`,
    cands,
    `</candidates>`,
    ``,
    `<existing project entries>`,
    proj,
    `</existing project entries>`,
    ``,
    `<existing global entries>`,
    glob,
    `</existing global entries>`,
    ``,
    `Decide each candidate as JSON array.`,
  ].join("\n");
}

/* ============================== 管线 ============================== */

/** 提炼：会话文本 → 候选列表（传输/解析失败或有效空数组各补试一次；空数组仍视为成功，单段最多 2 次调用） */
export interface ExtractionOutcome {
  ok: boolean;
  candidates: MemoryCandidate[];
}

export async function extractMemoriesOutcome(
  creds: DistillerConfig,
  conversationText: string,
): Promise<ExtractionOutcome> {
  const attempt = async (): Promise<MemoryCandidate[] | null> => {
    const raw = await callLLM(creds, EXTRACTION_SYSTEM_PROMPT, buildExtractionPrompt(conversationText));
    if (!raw) return null;
    const parsed = parseCandidates(raw);
    if (!parsed) return null;
    // 过滤 priority < 70（模型偶尔违规输出）
    return parsed.filter((c) => c.priority >= 70);
  };

  let candidates = await attempt();
  if (!candidates) candidates = await attempt(); // 解析失败重试一次
  if (candidates && candidates.length === 0) candidates = await attempt(); // 空结果重试一次（模型随机漏提取）
  return { ok: candidates !== null, candidates: candidates ?? [] };
}

export async function extractMemories(
  creds: DistillerConfig,
  conversationText: string,
): Promise<MemoryCandidate[]> {
  return (await extractMemoriesOutcome(creds, conversationText)).candidates;
}

/** 裁决：候选 + 现有条目 → 决策列表（失败返回 null → 调用方降级为全 new） */
export async function judgeMemories(
  creds: DistillerConfig,
  candidates: MemoryCandidate[],
  projectEntries: Array<{ id: string; content: string }>,
  globalEntries: Array<{ id: string; content: string }>,
): Promise<JudgeDecision[] | null> {
  const raw = await callLLM(creds, JUDGE_SYSTEM_PROMPT, buildJudgePrompt(candidates, projectEntries, globalEntries));
  if (!raw) return null;
  const parsed = parseDecisions(raw);
  if (!parsed) return null;
  // 只保留候选范围内的 index
  return parsed.filter((d) => d.candidate_index >= 0 && d.candidate_index < candidates.length);
}

/** 注入配置（auto-memory.json 的 injection 段） */
export interface InjectionConfig {
  codegraphHint: boolean;
}

/** 读取注入配置；默认 codegraphHint=false（不占快照预算） */
export async function loadInjectionConfig(memDir: string): Promise<InjectionConfig> {
  try {
    const raw = await fs.readFile(join(memDir, "auto-memory.json"), "utf8");
    const cfg = JSON.parse(raw) as { injection?: Partial<InjectionConfig> };
    return { codegraphHint: cfg.injection?.codegraphHint === true };
  } catch {
    return { codegraphHint: false };
  }
}

/* ============================== 结构化 handoff（v2 item 3-A 补丁②） ============================== */

export const HANDOFF_SYSTEM_PROMPT = `You are a session handoff writer. Summarize the conversation BEFORE context compaction so no work is lost.

Return markdown ONLY with these exact headings in order:
### Decisions
### Artifacts
### Open State
### Next Steps

Rules:
- Decisions: key decisions and their rationale, one bullet each.
- Artifacts: files created/modified or outputs produced (with paths if mentioned).
- Open State: current in-progress work, unresolved issues, where things stand.
- Next Steps: concrete follow-ups, ordered by priority.
- If a section has nothing, write "None.".
- Use bullet points under each heading. No extra commentary.`;

export function buildHandoffPrompt(conversationText: string): string {
  return ["<conversation>", conversationText, "</conversation>", "Write the structured handoff now."].join("\n");
}

const HANDOFF_HEADINGS = ["### Decisions", "### Artifacts", "### Open State", "### Next Steps"];

/** 校验 handoff 是否含全部四节标题 */
export function validateHandoffStructure(text: string): boolean {
  return HANDOFF_HEADINGS.every((h) => text.includes(h));
}

/** 结构化 handoff（结构缺失时重试一次，仍失败返回 null） */
export async function callHandoffLLM(creds: DistillerConfig, conversationText: string): Promise<string | null> {
  const attempt = async (): Promise<string | null> => {
    const raw = await callLLM(creds, HANDOFF_SYSTEM_PROMPT, buildHandoffPrompt(conversationText));
    if (!raw || !validateHandoffStructure(raw)) return null;
    return raw;
  };
  const first = await attempt();
  if (first) return first;
  return attempt();
}

/* ============================== 长期记忆压缩（v2 item 3-B） ============================== */

/** 压缩配置（auto-memory.json 的 compression 段） */
export interface CompressionConfig {
  enabled: boolean;
  triggerChars: number;
}

/** 读取压缩配置；归档恢复尚未自动化，因此默认关闭，用户需显式启用。 */
export async function loadCompressionConfig(memDir: string): Promise<CompressionConfig> {
  try {
    const raw = await fs.readFile(join(memDir, "auto-memory.json"), "utf8");
    const cfg = JSON.parse(raw) as { compression?: Partial<CompressionConfig> };
    const t = cfg.compression?.triggerChars;
    return {
      enabled: cfg.compression?.enabled === true,
      // 类型/范围校验：非正数配置一律回落默认（字符串比较恒 false → 永不触发；负数 → 永远触发）
      triggerChars: typeof t === "number" && Number.isFinite(t) && t > 0 ? t : 12_000,
    };
  } catch {
    return { enabled: false, triggerChars: 12_000 };
  }
}

export const ARCHIVE_SELECT_SYSTEM_PROMPT = `You are a memory archivist. Given memory entries (id + date + preview), select entries to ARCHIVE (move out of the active memory file).

Rules:
- ARCHIVE (output its id): superseded progress facts, outdated facts, and finished artifacts that are no longer useful in active memory.
- The input has already excluded every work_task, every work_method, entries without a valid timestamp, and decisions/conventions younger than 90 days. Never invent or transform ids.
- Archive at most 30% of the entries in one pass.
- Output: JSON array of ids only, e.g. ["id1","id2"] — or [] if nothing should be archived.`;

export const ARCHIVE_SELECT_MAX_ENTRIES = 100;
export const ARCHIVE_DIGEST_ENTRY_MAX_CHARS = 2_000;
export const PROFILE_INPUT_MAX_ENTRIES = 200;
export const SKILL_INPUT_MAX_ENTRIES = 100;

export function buildArchiveSelectPrompt(entries: Array<{ id: string; content: string }>): string {
  const list = entries
    .slice(0, ARCHIVE_SELECT_MAX_ENTRIES)
    .map((e) => `[${e.id}] ${e.content.slice(0, 200)}`)
    .join("\n");
  return ["<entries>", list, "</entries>", "Output the ids to archive as a JSON array."].join("\n");
}

/** 解析归档选择输出（合法 id 数组）；失败返回 null */
export function parseArchiveSelection(raw: string): string[] | null {
  const json = extractJson(raw);
  if (!json) return null;
  try {
    const arr = JSON.parse(json);
    if (!Array.isArray(arr)) return null;
    const ids = arr.filter((x): x is string => typeof x === "string" && /^[a-z0-9_-]+$/.test(x));
    return ids;
  } catch {
    return null;
  }
}

/** 归档选择调用（失败/空返回 null） */
export async function callArchiveSelect(
  creds: DistillerConfig,
  entries: Array<{ id: string; content: string }>,
): Promise<string[] | null> {
  const raw = await callLLM(creds, ARCHIVE_SELECT_SYSTEM_PROMPT, buildArchiveSelectPrompt(entries));
  if (!raw) return null;
  return parseArchiveSelection(raw);
}

export const ARCHIVE_DIGEST_SYSTEM_PROMPT = `You are a memory summarizer. Given archived memory entries, produce a compact structured digest for future retrieval.

Return markdown ONLY with these exact headings:
### Decisions
### Facts
### Resolved

Rules:
- One bullet per distinct topic; merge duplicates; keep concrete details (numbers, names).
- Decisions: key decisions from the archived entries.
- Facts: stable facts/requirements worth remembering.
- Resolved: tasks/issues that were completed/closed.
- If a section has nothing, write "None.". No extra commentary.`;

export function buildArchiveDigestPrompt(entries: Array<{ id: string; content: string }>): string {
  const list = entries
    .map((e) => `[${e.id}] ${e.content.slice(0, ARCHIVE_DIGEST_ENTRY_MAX_CHARS)}`)
    .join("\n\n");
  return ["<archived entries>", list, "</archived entries>", "Write the digest now."].join("\n");
}

/** 归档 digest 调用（失败返回 null） */
export async function callArchiveDigest(
  creds: DistillerConfig,
  entries: Array<{ id: string; content: string }>,
): Promise<string | null> {
  const raw = await callLLM(creds, ARCHIVE_DIGEST_SYSTEM_PROMPT, buildArchiveDigestPrompt(entries));
  if (!raw) return null;
  return raw.trim() || null;
}

/* ============================== L3 用户画像聚合（v2 item 1） ============================== */

/** 画像分区白名单（与 mymemory 的 PROFILE_SECTIONS 一致） */
export const PROFILE_SECTIONS = ["## 偏好", "## 习惯与工作方式", "## 领域与项目关注"] as const;

export interface ProfileAction {
  action: "add" | "update" | "keep";
  section: string;
  content?: string;
  target_id?: string;
  evidence_ids?: string[];
}

export const PROFILE_AGGREGATE_SYSTEM_PROMPT = `You maintain a cross-project user profile (PROFILE.md), aggregated from GLOBAL memory entries.

Input: current profile entries + global memory entries (id, date, content).
Output: JSON array of actions, max 5:
[{"action":"add","section":"## 偏好","content":"...","evidence_ids":["id1","id2"]},
 {"action":"update","section":"## 偏好","target_id":"existing profile entry id","content":"...","evidence_ids":["id1"]},
 {"action":"keep","section":"## 偏好","target_id":"existing id"}]

Rules:
- section must be one of: ## 偏好 / ## 习惯与工作方式 / ## 领域与项目关注.
- add: only for a stable preference/habit supported by AT LEAST 2 global entries from DIFFERENT dates (list them in evidence_ids).
- update: refresh an existing profile entry when newer global evidence exists (at least 1 evidence id).
- keep: entry is still accurate, no change.
- Never output a delete action.
- content: one complete concise sentence.
- If nothing meaningful: output [].`;

export function buildProfileAggregatePrompt(
  profileEntries: Array<{ id: string; content: string }>,
  globalEntries: Array<{ id: string; date: string; content: string }>,
): string {
  const recentProfile = profileEntries.slice(-PROFILE_INPUT_MAX_ENTRIES);
  const recentGlobal = globalEntries.slice(-PROFILE_INPUT_MAX_ENTRIES);
  const prof = recentProfile.length
    ? recentProfile.map((e) => `[${e.id}] ${e.content.slice(0, 200)}`).join("\n")
    : "(none)";
  const glob = recentGlobal.length
    ? recentGlobal.map((e) => `[${e.id}] (${e.date}) ${e.content.slice(0, 200)}`).join("\n")
    : "(none)";
  return [
    "<current profile>",
    prof,
    "</current profile>",
    "",
    "<global memory entries>",
    glob,
    "</global memory entries>",
    "",
    "Output profile actions as JSON array.",
  ].join("\n");
}

/** 解析画像聚合输出（白名单/字段校验）；失败返回 null */
export function parseProfileActions(raw: string): ProfileAction[] | null {
  const json = extractJson(raw);
  if (!json) return null;
  try {
    const arr = JSON.parse(json);
    if (!Array.isArray(arr)) return null;
    const valid = arr.filter(
      (a): a is ProfileAction =>
        a &&
        typeof a === "object" &&
        (a.action === "add" || a.action === "update" || a.action === "keep") &&
        typeof a.section === "string" &&
        PROFILE_SECTIONS.includes(a.section as (typeof PROFILE_SECTIONS)[number]) &&
        (a.content === undefined || (typeof a.content === "string" && a.content.length <= 4_000)) &&
        (a.target_id === undefined || typeof a.target_id === "string") &&
        (a.evidence_ids === undefined || (Array.isArray(a.evidence_ids) && a.evidence_ids.every((id: unknown) => typeof id === "string"))) &&
        (a.action !== "add" || typeof a.content === "string"),
    );
    return valid;
  } catch {
    return null;
  }
}

/** 画像聚合调用（失败返回 null） */
export async function callProfileAggregate(
  creds: DistillerConfig,
  profileEntries: Array<{ id: string; content: string }>,
  globalEntries: Array<{ id: string; date: string; content: string }>,
): Promise<ProfileAction[] | null> {
  const raw = await callLLM(creds, PROFILE_AGGREGATE_SYSTEM_PROMPT, buildProfileAggregatePrompt(profileEntries, globalEntries));
  if (!raw) return null;
  return parseProfileActions(raw);
}

/* ============================== Skill 检测（v2 item 2） ============================== */

export interface SkillCandidate {
  name: string;
  description: string;
  body: string;
  evidence_ids?: string[];
  reuse_count?: number;
}

export const SKILL_DETECT_SYSTEM_PROMPT = `You are a skill curator. Given work_method memory entries (reusable methods/SOPs/experience), propose skills worth promoting to reusable skill files.

For each candidate skill output:
[{"name":"slug-name","description":"one line","body":"full skill instructions (SOP steps, rules)","evidence_ids":["id1","id2"],"reuse_count":N}]

Rules:
- Only propose when entries show a REPEATABLE workflow/method (reuse_count >= 2 or clearly reusable).
- name: kebab-case, concise (english or pinyin).
- body: complete actionable instructions the agent can follow verbatim, in Chinese, 100-300 chars.
- Max 3 candidates. If nothing qualifies: [].`;

export function buildSkillDetectPrompt(methods: Array<{ id: string; content: string }>): string {
  const list = methods
    .slice(-SKILL_INPUT_MAX_ENTRIES)
    .map((m) => `[${m.id}] ${m.content.slice(0, 300)}`)
    .join("\n");
  return ["<work_method entries>", list, "</work_method entries>", "Propose skill candidates as JSON array."].join("\n");
}

/** 解析 Skill 候选（字段校验）；失败返回 null */
export function parseSkillCandidates(raw: string): SkillCandidate[] | null {
  const json = extractJson(raw);
  if (!json) return null;
  try {
    const arr = JSON.parse(json);
    if (!Array.isArray(arr)) return null;
    const valid = arr.filter(
      (c): c is SkillCandidate =>
        c &&
        typeof c === "object" &&
        typeof c.name === "string" &&
        /^[a-z0-9-]+$/.test(c.name) &&
        typeof c.description === "string" &&
        typeof c.body === "string" &&
        c.body.trim().length > 0 &&
        c.description.length <= 1_024 &&
        c.body.length <= 50_000 &&
        (c.evidence_ids === undefined || (Array.isArray(c.evidence_ids) && c.evidence_ids.every((id: unknown) => typeof id === "string"))) &&
        (c.reuse_count === undefined || (typeof c.reuse_count === "number" && Number.isFinite(c.reuse_count))),
    );
    return valid;
  } catch {
    return null;
  }
}

/** Skill 检测调用（失败返回 null） */
export async function callSkillDetect(
  creds: DistillerConfig,
  methods: Array<{ id: string; content: string }>,
): Promise<SkillCandidate[] | null> {
  const raw = await callLLM(creds, SKILL_DETECT_SYSTEM_PROMPT, buildSkillDetectPrompt(methods));
  if (!raw) return null;
  return parseSkillCandidates(raw);
}

/* ============================== 分段提炼（v2 item 4） ============================== */

/** 单段提炼的会话文本上限（超过则分段） */
export const DISTILL_MAX_CHARS = 30_000;
/** 分段段长 */
export const SEGMENT_CHARS = 25_000;
/** 段间重叠（10%，防切分处上下文断裂） */
export const SEGMENT_OVERLAP = 2_500;
/** 分段后送裁决的候选上限（按 priority 降序截断，防长会话裁决输入膨胀） */
export const MAX_JUDGE_CANDIDATES = 10;
/** 最多分段数（超长先截尾部，避免 LLM 调用无界） */
export const MAX_SEGMENTS = 8;

/**
 * 长会话分段提炼（v2 item 4）：
 *  - ≤ DISTILL_MAX_CHARS：直通单段提炼（行为不变）
 *  - > 阈值：切段（SEGMENT_CHARS 段长 + SEGMENT_OVERLAP 重叠），逐段提炼，单段失败隔离
 *  - 超长（> MAX_SEGMENTS 段）：先截尾部（保近期决策；分段保中早期决策）
 *  - 合并后按 priority 降序截断至 MAX_JUDGE_CANDIDATES
 */
export async function extractMemoriesSegmented(
  creds: DistillerConfig,
  conversationText: string,
): Promise<MemoryCandidate[]> {
  return (await extractMemoriesSegmentedOutcome(creds, conversationText)).candidates;
}

export async function extractMemoriesSegmentedOutcome(
  creds: DistillerConfig,
  conversationText: string,
): Promise<ExtractionOutcome> {
  // 按段数上限反推字符上限：步进 = 段长 - 重叠；cap = MAX_SEGMENTS × 步进 时恰好产生 ≤MAX_SEGMENTS 段
  const cap = MAX_SEGMENTS * (SEGMENT_CHARS - SEGMENT_OVERLAP);
  const text =
    conversationText.length > cap ? conversationText.slice(-cap) : conversationText;

  if (text.length <= DISTILL_MAX_CHARS) {
    return extractMemoriesOutcome(creds, text);
  }

  const segments: string[] = [];
  let start = 0;
  while (start < text.length) {
    segments.push(text.slice(start, start + SEGMENT_CHARS));
    start += SEGMENT_CHARS - SEGMENT_OVERLAP;
  }

  const results = await Promise.all(
    segments.map((seg) => extractMemoriesOutcome(creds, seg).catch(() => ({ ok: false, candidates: [] }))),
  );
  return {
    ok: results.some((result) => result.ok),
    candidates: results
    .flatMap((result) => result.candidates)
    .sort((a, b) => b.priority - a.priority)
    .slice(0, MAX_JUDGE_CANDIDATES),
  };
}
