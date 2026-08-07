/**
 * store.ts — 记忆文件存储层（opencode-mymemory）
 *
 * 管理全局记忆与项目记忆：
 *  - 全局：~/.opencode-memory/MEMORY.md（手动 + 自动提炼 global 条目混合）
 *  - 项目：~/.opencode-memory/projects/<slug>/MEMORY.md，四节分：
 *      ## 项目背景    — work_fact (priority < 90)
 *      ## 决策与约定  — work_fact (priority ≥ 90)
 *      ## 方法与经验  — work_method
 *      ## 进度与待办  — work_task / work_artifact
 *  - 条目格式：`<!-- YYYY-MM-DD HH:mm:ss [8hex] -->` + 内容（兼容 pi-memory 规范）
 *  - 原子写入：临时文件 + 重命名；同进程内同文件 read-modify-write 串行化
 */

import { join, dirname, basename } from "path";
import { createHash, randomUUID } from "crypto";
import { hostname } from "os";
import { promises as fs } from "fs";

export const PROJECT_SECTIONS = {
  background: "## 项目背景",
  decisions: "## 决策与约定",
  methods: "## 方法与经验",
  progress: "## 进度与待办",
} as const;

export type ProjectSection = keyof typeof PROJECT_SECTIONS;

/** 全局记忆分区（MEMORY.md）：自动提炼条目落此节，手动条目保持在节上方（手动区） */
export const GLOBAL_SECTIONS = {
  auto: "## 自动提炼",
} as const;

export const PROFILE_SECTIONS = ["## 偏好", "## 习惯与工作方式", "## 领域与项目关注"] as const;

/** Reserved document headings. Entry content is escaped before storage so these remain unambiguous. */
const KNOWN_SECTIONS = new Set<string>([
  ...Object.values(PROJECT_SECTIONS),
  ...Object.values(GLOBAL_SECTIONS),
  ...PROFILE_SECTIONS,
]);
const ARCHIVE_MONTH_SECTION = /^##\s\d{4}-\d{2}$/;

/** In-process serialization for read-modify-write operations on the same file. */
const fileQueues = new Map<string, Promise<void>>();

const LOCK_SUFFIX = ".opencode-mymemory.lock";
const LOCK_HOST = hostname();
const DEFAULT_LOCK_TIMEOUT_MS = 15_000;
const DEFAULT_UNKNOWN_LOCK_STALE_MS = 120_000;
const SAME_HOST_LOCK_MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface LockMetadata {
  token: string;
  pid: number;
  hostname: string;
  createdAt: string;
}

export class FileLockTimeoutError extends Error {
  constructor(lockFile: string) {
    super(`Timed out waiting for cross-process file lock: ${lockFile}`);
    this.name = "FileLockTimeoutError";
  }
}

export function crossProcessLockPath(file: string): string {
  return `${file}${LOCK_SUFFIX}`;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function reapAbandonedLock(lockFile: string, staleMs: number): Promise<boolean> {
  let stat;
  let metadata: Partial<LockMetadata> | null = null;
  try {
    stat = await fs.stat(lockFile);
    try {
      metadata = JSON.parse(await fs.readFile(lockFile, "utf8")) as Partial<LockMetadata>;
    } catch {
      metadata = null;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }

  const ageMs = Date.now() - stat.mtimeMs;
  const sameHostOwner = metadata?.hostname === LOCK_HOST && typeof metadata.pid === "number";
  const abandoned = sameHostOwner
    ? !isProcessAlive(metadata!.pid!) || ageMs > SAME_HOST_LOCK_MAX_AGE_MS
    : ageMs > staleMs;
  if (!abandoned) return false;

  const claimed = `${lockFile}.stale-${randomUUID()}`;
  try {
    await fs.rename(lockFile, claimed);
    await fs.unlink(claimed).catch(() => undefined);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    return false; // another process won the stale-lock claim
  }
}

/**
 * Cross-process advisory lock backed by an exclusive lock file.
 * Same-host crashed owners are detected by PID; malformed/foreign-host locks use an age threshold.
 */
export async function acquireCrossProcessFileLock(
  file: string,
  options: { timeoutMs?: number; staleMs?: number } = {},
): Promise<() => Promise<void>> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const staleMs = options.staleMs ?? DEFAULT_UNKNOWN_LOCK_STALE_MS;
  const lockFile = crossProcessLockPath(file);
  const token = randomUUID();
  const startedAt = Date.now();
  await fs.mkdir(dirname(lockFile), { recursive: true });

  for (;;) {
    try {
      const handle = await fs.open(lockFile, "wx");
      try {
        const metadata: LockMetadata = {
          token,
          pid: process.pid,
          hostname: LOCK_HOST,
          createdAt: new Date().toISOString(),
        };
        await handle.writeFile(JSON.stringify(metadata), "utf8");
      } finally {
        await handle.close();
      }
      return async () => {
        try {
          const current = JSON.parse(await fs.readFile(lockFile, "utf8")) as Partial<LockMetadata>;
          if (current.token === token) await fs.unlink(lockFile);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Windows：高频锁创建/删除时 Defender/文件系统会瞬时锁定路径，wx 偶发 EPERM/EACCES
      // （非 EEXIST 也不应视为失败——与 EEXIST 同样走重试，瞬时现象下一轮即恢复）
      if (code !== "EEXIST" && code !== "EPERM" && code !== "EACCES") throw error;
      if (await reapAbandonedLock(lockFile, staleMs)) continue;
      if (Date.now() - startedAt >= timeoutMs) throw new FileLockTimeoutError(lockFile);
      await new Promise((resolve) => setTimeout(resolve, 20 + Math.floor(Math.random() * 40)));
    }
  }
}

export async function tryAcquireCrossProcessFileLock(
  file: string,
  options: { timeoutMs?: number; staleMs?: number } = {},
): Promise<(() => Promise<void>) | null> {
  try {
    return await acquireCrossProcessFileLock(file, options);
  } catch (error) {
    if (error instanceof FileLockTimeoutError) return null;
    throw error;
  }
}

export async function withFileQueue<T>(file: string, operation: () => Promise<T>): Promise<T> {
  const key = file.toLowerCase();
  const previous = fileQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const queued = previous.catch(() => undefined).then(() => gate);
  fileQueues.set(key, queued);
  await previous.catch(() => undefined);
  let releaseCrossProcess: (() => Promise<void>) | undefined;
  try {
    releaseCrossProcess = await acquireCrossProcessFileLock(file);
    return await operation();
  } finally {
    if (releaseCrossProcess) {
      await releaseCrossProcess().catch((error) => {
        console.error(`[opencode-mymemory] failed to release file lock: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
    release();
    if (fileQueues.get(key) === queued) fileQueues.delete(key);
  }
}

async function atomicWriteUnlocked(file: string, content: string): Promise<void> {
  await fs.mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${Date.now()}-${randomUUID().slice(0, 8)}`;
  await fs.writeFile(tmp, content, "utf8");
  await fs.rename(tmp, file);
}

export async function atomicWriteFile(file: string, content: string): Promise<void> {
  await withFileQueue(file, () => atomicWriteUnlocked(file, content));
}

export async function appendFileQueued(file: string, text: string): Promise<void> {
  await withFileQueue(file, async () => {
    const current = await readFileSafe(file);
    await atomicWriteUnlocked(file, current + text);
  });
}

export async function updateFileQueued(
  file: string,
  updater: (current: string) => string | Promise<string>,
): Promise<void> {
  await withFileQueue(file, async () => {
    const current = await readFileSafe(file);
    await atomicWriteUnlocked(file, await updater(current));
  });
}

/** 清理为 slug（pi-auto-memory 同款）：非字母数字 → `-`，转小写 */
export function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "root";
}

/** Path-safe project directory key that preserves readable Unicode identifiers. */
export function sanitizeProjectSlug(name: string): string {
  return name
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "root";
}

/** 从目录解析项目 slug：git 仓库根目录名优先，否则目录名 */
export async function resolveSlug(directory: string): Promise<string> {
  try {
    return slugify(basename(await resolveProjectRoot(directory)));
  } catch {
    return slugify(basename(directory));
  }
}

/** 从目录向上找 git 根目录（无 .git 时返回目录本身） */
export async function resolveProjectRoot(directory: string): Promise<string> {
  let dir = directory;
  try {
    for (let i = 0; i < 10; i++) {
      if (await fs.stat(join(dir, ".git")).then(() => true).catch(() => false)) {
        return dir;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch { /* 回退 */ }
  return directory;
}

/** Stable, readable project key: a safe Unicode basename plus the OpenCode project id. */
export async function resolveProjectIdentity(projectId: string, directory: string): Promise<string> {
  const root = await resolveProjectRoot(directory);
  const readable = basename(root)
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const suffix = createHash("sha256").update(projectId).digest("hex").slice(0, 8);
  return `${readable || "project"}-${suffix}`;
}

export interface ProjectMigrationPlan {
  status: "none" | "ready" | "conflict";
  legacySlug: string;
  targetSlug: string;
  message: string;
}

/** Detect a legacy basename-only project directory. This function never mutates data. */
export async function inspectLegacyProjectMigration(
  memDir: string,
  projectId: string,
  directory: string,
): Promise<ProjectMigrationPlan> {
  const legacySlug = await resolveSlug(directory);
  const targetSlug = await resolveProjectIdentity(projectId, directory);
  const legacyDir = join(memDir, "projects", legacySlug);
  const targetDir = join(memDir, "projects", targetSlug);
  const legacyExists = await fs.stat(legacyDir).then((s) => s.isDirectory()).catch(() => false);
  const targetExists = await fs.stat(targetDir).then((s) => s.isDirectory()).catch(() => false);
  if (!legacyExists || legacySlug === targetSlug) {
    return { status: "none", legacySlug, targetSlug, message: "No legacy project directory needs migration." };
  }
  if (targetExists) {
    return {
      status: "conflict",
      legacySlug,
      targetSlug,
      message: `Migration conflict: both "${legacySlug}" and "${targetSlug}" exist; refusing to merge automatically.`,
    };
  }
  return {
    status: "ready",
    legacySlug,
    targetSlug,
    message: `Legacy project "${legacySlug}" can be moved to "${targetSlug}".`,
  };
}

/** Explicit, non-merging legacy migration. confirm=false is a dry-run. */
export async function migrateLegacyProject(
  memDir: string,
  projectId: string,
  directory: string,
  confirm: boolean,
): Promise<ProjectMigrationPlan> {
  const plan = await inspectLegacyProjectMigration(memDir, projectId, directory);
  if (plan.status !== "ready" || !confirm) return plan;
  await fs.rename(
    join(memDir, "projects", plan.legacySlug),
    join(memDir, "projects", plan.targetSlug),
  );
  return { ...plan, status: "none", message: `Migrated "${plan.legacySlug}" to "${plan.targetSlug}".` };
}

/** 提取记忆条目：时间戳注释 + 后续内容，直到下一个注释或末尾 */
export interface MemoryEntry {
  id: string;
  content: string;
}

const ENTRY_META = /^<!-- \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \[([a-z0-9_-]+)\] -->$/;

export interface ParsedMemoryEntry extends MemoryEntry {
  raw: string;
  timestamp: string;
  section: string;
}

function isStructuralSection(lines: string[], index: number, hasOpenEntry: boolean): boolean {
  const heading = lines[index].trim();
  if (!KNOWN_SECTIONS.has(heading) && !ARCHIVE_MONTH_SECTION.test(heading)) return false;
  if (!hasOpenEntry) return true;
  for (let i = index + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("<!-- imported-from:")) continue;
    return ENTRY_META.test(trimmed);
  }
  return false;
}

/** Single structural parser shared by search, update, merge, archive and imports. */
export function parseMemoryDocument(text: string): ParsedMemoryEntry[] {
  const entries: ParsedMemoryEntry[] = [];
  const lines = text.split("\n");
  let currentSection = "leading";
  let currentId: string | null = null;
  let currentMeta = "";
  let currentTimestamp = "";
  let currentLines: string[] = [];
  const flush = () => {
    if (currentId) {
      const content = currentLines.join("\n").trim();
      if (content) entries.push({
        id: currentId,
        content,
        raw: [currentMeta, ...currentLines].join("\n").trimEnd(),
        timestamp: currentTimestamp,
        section: currentSection,
      });
    }
    currentId = null;
    currentMeta = "";
    currentTimestamp = "";
    currentLines = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (isStructuralSection(lines, i, currentId !== null)) {
      flush();
      currentSection = trimmed;
      continue;
    }
    const m = trimmed.match(ENTRY_META);
    if (m) {
      flush();
      currentId = m[1];
      currentMeta = line;
      currentTimestamp = trimmed.match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)?.[0] ?? "";
    } else if (currentId) {
      currentLines.push(line);
    }
  }
  flush();
  return entries;
}

/** 从记忆文件文本中提取所有条目（供裁决使用） */
export function parseEntries(text: string): MemoryEntry[] {
  return parseMemoryDocument(text).map(({ id, content }) => ({ id, content }));
}

/** 在对应分节下追加条目（无该节则创建；原子写入） */
export async function appendToSection(file: string, section: string, entryBlock: string): Promise<void> {
  await withFileQueue(file, async () => {
    let content = "";
    try {
      content = await fs.readFile(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const sectionHeader = `## ${section.replace(/^##\s*/, "")}`;
    const lines = content.split("\n");
    const idx = lines.findIndex((l, i) => l.trim() === sectionHeader && isStructuralSection(lines, i, false));
    if (idx === -1) {
      const prefix = content.trim() ? "\n" : "";
      content = `${content}${prefix}${sectionHeader}\n${entryBlock}`;
    } else {
      let insertAt = lines.length;
      for (let i = idx + 1; i < lines.length; i++) {
        if (isStructuralSection(lines, i, false)) {
          insertAt = i;
          break;
        }
      }
      const head = lines.slice(0, insertAt).join("\n");
      const tail = lines.slice(insertAt).join("\n");
      content = `${head}${head && !head.endsWith("\n") ? "\n" : ""}${entryBlock}${tail ? "\n" + tail : ""}`;
    }
    await atomicWriteUnlocked(file, content);
  });
}

/** 在指定节之前插入条目块（手动区维护：手动条目永远在自动分区节之前）；节不存在则追加到文件末尾；原子写入 */
export async function appendBeforeSection(file: string, section: string, entryBlock: string): Promise<void> {
  await withFileQueue(file, async () => {
    let content = "";
    try {
      content = await fs.readFile(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const sectionHeader = `## ${section.replace(/^##\s*/, "")}`;
    const lines = content.split("\n");
    const idx = lines.findIndex((l, i) => l.trim() === sectionHeader && isStructuralSection(lines, i, false));
    if (idx === -1) {
      const prefix = content.trim() ? "\n" : "";
      content = `${content}${prefix}${entryBlock}`;
    } else {
      const head = lines.slice(0, idx).join("\n");
      const tail = lines.slice(idx).join("\n");
      content = `${head}${head && !head.endsWith("\n") ? "\n" : ""}${entryBlock}${tail}`;
    }
    await atomicWriteUnlocked(file, content);
  });
}

/**
 * 按已知节名把条目分组（条目归属其所在节；节头之前的条目归 "leading"）。
 * 供 pi 记忆导入按节落位使用。
 */
export function parseEntriesBySection(text: string): Map<string, MemoryEntry[]> {
  const result = new Map<string, MemoryEntry[]>();
  for (const entry of parseMemoryDocument(text)) {
    const list = result.get(entry.section) ?? [];
    list.push({ id: entry.id, content: entry.content });
    result.set(entry.section, list);
  }
  return result;
}

/* ============================== Skill 资产提升（v2 item 2） ============================== */

/** Skill 注册记录 */
export interface SkillRegistryEntry {
  name: string;
  path: string;
  promotedAt: string;
  sourceEntryIds: string[];
  status: "active" | "demoted";
  demotedPath?: string;
}

export interface SkillRegistry {
  skills: SkillRegistryEntry[];
}

function isSkillRegistryEntry(value: unknown): value is SkillRegistryEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.name === "string" &&
    typeof entry.path === "string" &&
    typeof entry.promotedAt === "string" &&
    Array.isArray(entry.sourceEntryIds) &&
    entry.sourceEntryIds.every((id) => typeof id === "string") &&
    (entry.status === "active" || entry.status === "demoted") &&
    (entry.demotedPath === undefined || typeof entry.demotedPath === "string")
  );
}

/** 读取 skill 注册表（文件缺失返回空表；JSON 损坏抛错——防止调用方拿空表覆盖写回、丢失全部已有记录） */
export async function readSkillRegistry(regFile: string): Promise<SkillRegistry> {
  let raw: string;
  try {
    raw = await fs.readFile(regFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { skills: [] };
  }
  const parsed = JSON.parse(raw) as Partial<SkillRegistry>; // 损坏 → 抛 SyntaxError，由调用方 catch 呈现给用户
  if (!Array.isArray(parsed.skills) || !parsed.skills.every(isSkillRegistryEntry)) {
    throw new TypeError("Invalid skills-registry.json schema; refusing to treat it as an empty registry.");
  }
  return { skills: parsed.skills };
}

/** 原子写注册表 */
export async function writeSkillRegistry(regFile: string, reg: SkillRegistry): Promise<void> {
  await atomicWriteFile(regFile, JSON.stringify(reg, null, 2) + "\n");
}

/** 校验 SKILL.md frontmatter（轻量：首行 ---、含 name: 与 description:、闭合 ---） */
export function validateSkillFrontmatter(text: string): boolean {
  const lines = text.split("\n");
  if (!lines[0]?.trim().startsWith("---")) return false;
  const end = lines.slice(1).findIndex((l) => l.trim() === "---");
  if (end < 0) return false;
  const fm = lines.slice(1, 1 + end).join("\n");
  return /^name:\s*\S+/m.test(fm) && /^description:\s*\S+/m.test(fm);
}

export function isValidSkillName(name: string): boolean {
  return name.length >= 1 && name.length <= 64 && /^(?!.*--)[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
}

/** 生成 SKILL.md 内容（frontmatter + 溯源注释 + 正文） */
export function buildSkillFile(name: string, description: string, body: string, sourceEntryIds: string[]): string {
  const provenance = sourceEntryIds.length ? `<!-- promoted-from: ${sourceEntryIds.join(",")} -->` : "";
  return [
    "---",
    `name: ${JSON.stringify(name)}`,
    `description: ${JSON.stringify(description)}`,
    "---",
    "",
    provenance,
    "",
    body.trim(),
    "",
  ].join("\n");
}

/* ============================== L3 用户画像（v2 item 1） ============================== */

/** 画像聚合动作（与 distiller.ProfileAction 结构一致） */
export interface ProfileActionInput {
  action: "add" | "update" | "keep";
  section: string;
  content?: string;
  target_id?: string;
  evidence_ids?: string[];
}

/**
 * 应用画像聚合动作（代码硬规则，不依赖模型自觉）：
 *  - add：证据 ≥2 个不同日期才写入（证据门槛，防偏好横跳）
 *  - update：target 必须存在且内容非空
 *  - keep/其余：忽略；delete 类型天然不存在
 *  - 单次 ≤ maxActions；节白名单外忽略
 * 返回应用条数。
 */
export async function applyProfileActions(
  profileFile: string,
  globalBlocks: EntryBlock[],
  actions: ProfileActionInput[],
  maxActions: number,
  timestamp: string,
): Promise<number> {
  // 证据日期索引：id → 出现日期集合
  const evidenceDates = new Map<string, Set<string>>();
  for (const b of globalBlocks) {
    if (!b.timestamp) continue;
    const set = evidenceDates.get(b.id) ?? new Set<string>();
    set.add(b.timestamp.slice(0, 10));
    evidenceDates.set(b.id, set);
  }
  const profileEntries = parseMemoryDocument(await readFileSafe(profileFile));
  const profileById = new Map(profileEntries.map((e) => [e.id, e]));
  const sectionSet = new Set<string>(PROFILE_SECTIONS);

  let applied = 0;
  for (const a of actions.slice(0, maxActions)) {
    if (!sectionSet.has(a.section)) continue;
    if (a.action === "add" && typeof a.content === "string" && a.content.trim()) {
      const evDates = new Set<string>();
      for (const id of a.evidence_ids ?? []) {
        for (const date of evidenceDates.get(id) ?? []) evDates.add(date);
      }
      if (evDates.size < 2) continue; // 证据门槛
      await appendToSection(profileFile, a.section, buildEntryBlock(timestamp, a.content.trim()));
      applied++;
    } else if (a.action === "update" && a.target_id && profileById.has(a.target_id) && typeof a.content === "string" && a.content.trim()) {
      const target = profileById.get(a.target_id)!;
      const evidence = (a.evidence_ids ?? [])
        .flatMap((id) => globalBlocks.filter((b) => b.id === id))
        .filter((b) => Boolean(b.timestamp));
      if (!evidence.some((b) => b.timestamp > target.timestamp)) continue;
      await updateEntry(profileFile, a.target_id, a.content.trim());
      applied++;
    }
    // keep：无操作
  }
  return applied;
}

/* ============================== 记忆压缩归档（v2 item 3-B） ============================== */

/** ARCHIVE.md 路径（项目级归档） */
export function archivePath(memDir: string, slug: string): string {
  return join(memDir, "projects", sanitizeProjectSlug(slug), "ARCHIVE.md");
}

/** 原始条目块（归档用：保留原时间戳与原 id） */
export interface EntryBlock {
  id: string;
  raw: string;
  timestamp: string;
}

/** Deterministic compression guard. Unknown dates, methods, tasks, and recent decisions stay active. */
export function isArchiveEligible(entry: ParsedMemoryEntry, now = Date.now()): boolean {
  if (!entry.timestamp) return false;
  if (entry.content.includes("#work_method") || entry.content.includes("#work_task")) return false;
  // Keep the active archive pointer visible across repeated/manual compression passes.
  if (entry.content.includes("已归档至 ARCHIVE.md")) return false;
  if (entry.section === PROJECT_SECTIONS.decisions) {
    const timestamp = Date.parse(entry.timestamp.replace(" ", "T"));
    if (!Number.isFinite(timestamp) || timestamp >= now - 90 * 86_400_000) return false;
  }
  return true;
}

const ARCHIVE_ORIGIN_META = /^<!-- archived-from-section: (background|decisions|methods|progress) -->$/;

/** Preserve the original project section inside an archived entry without changing its id/timestamp. */
export function buildArchivedEntryBlock(entry: ParsedMemoryEntry): string {
  const origin = (Object.entries(PROJECT_SECTIONS) as Array<[ProjectSection, string]>)
    .find(([, heading]) => heading === entry.section)?.[0];
  if (!origin) return entry.raw;
  const lines = entry.raw.split("\n");
  lines.splice(1, 0, `<!-- archived-from-section: ${origin} -->`);
  return lines.join("\n");
}

export function archivedOriginSection(entry: ParsedMemoryEntry): string | undefined {
  for (const line of entry.raw.split("\n")) {
    const key = line.trim().match(ARCHIVE_ORIGIN_META)?.[1] as ProjectSection | undefined;
    if (key) return PROJECT_SECTIONS[key];
  }
  return undefined;
}

export function stripArchivedOriginMarker(raw: string): string {
  return raw
    .split("\n")
    .filter((line) => !ARCHIVE_ORIGIN_META.test(line.trim()))
    .join("\n");
}

/** 提取全部条目块（原始格式）；timestamp 为空字符串表示解析不到 */
export function extractEntryBlocks(text: string): EntryBlock[] {
  return parseMemoryDocument(text).map(({ id, raw, timestamp }) => ({ id, raw, timestamp }));
}

/** 从记忆文件按 id 删除条目块（原子写）；返回删除数 */
export async function removeEntries(file: string, ids: string[]): Promise<number> {
  return withFileQueue(file, async () => {
    const idSet = new Set(ids);
    const content = await readFileSafe(file);
    if (!content) return 0;
    const out: string[] = [];
    let removing = false;
    let removed = 0;
    const lines = content.split("\n");
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      if (removing && isStructuralSection(lines, index, true)) removing = false;
      const m = line.trim().match(ENTRY_META);
      if (m) {
        if (idSet.has(m[1])) {
          removing = true;
          removed++;
          continue;
        }
        removing = false;
      }
      if (removing) continue;
      out.push(line);
    }
    if (!removed) return 0;
    await atomicWriteUnlocked(file, out.join("\n"));
    return removed;
  });
}

/** 追加条目块到 ARCHIVE.md 的 YYYY-MM 月节内（无该节则创建；节边界 = 下一个 "## " 标题或 EOF；原子写） */
export async function appendToArchive(file: string, month: string, entryBlock: string): Promise<void> {
  await withFileQueue(file, async () => {
    const content = await readFileSafe(file);
    const sectionHeader = `## ${month}`;
    const lines = content.split("\n");
    const idx = lines.findIndex((l) => l.trim() === sectionHeader);
    if (idx === -1) {
      const prefix = content.trim() ? "\n" : "";
      await atomicWriteUnlocked(file, `${content}${prefix}${sectionHeader}\n${entryBlock}`);
      return;
    }
    let insertAt = lines.length;
    for (let i = idx + 1; i < lines.length; i++) {
      if (/^##\s\d{4}-\d{2}$/.test(lines[i].trim())) {
        insertAt = i;
        break;
      }
    }
    const head = lines.slice(0, insertAt).join("\n");
    const tail = lines.slice(insertAt).join("\n");
    await atomicWriteUnlocked(file, `${head}${head && !head.endsWith("\n") ? "\n" : ""}${entryBlock}${tail ? "\n" + tail : ""}`);
  });
}

/* ============================== 孤儿项目清理（v2 item 9） ============================== */

/** 项目记忆目录信息（report 用） */
export interface ProjectInfo {
  slug: string;
  entries: number;
  bytes: number;
  lastWrite: string;
  suspect: boolean;
}

/** 列出全部项目记忆（按 slug 排序；> suspectDays 未写入标记 suspect） */
export async function listProjects(memDir: string, suspectDays = 60): Promise<ProjectInfo[]> {
  const projectsDir = join(memDir, "projects");
  const dirs = await fs.readdir(projectsDir).catch(() => [] as string[]);
  const out: ProjectInfo[] = [];
  for (const slug of dirs) {
    const file = projectMemoryPath(memDir, slug);
    const content = await readFileSafe(file);
    if (!content.trim()) continue;
    const st = await fs.stat(file).catch(() => null);
    const days = st ? (Date.now() - st.mtimeMs) / 86_400_000 : Number.POSITIVE_INFINITY;
    out.push({
      slug,
      entries: parseEntries(content).length,
      bytes: content.length,
      lastWrite: st ? localStamp(new Date(st.mtimeMs)) : "unknown",
      suspect: days > suspectDays,
    });
  }
  return out.sort((a, b) => a.slug.localeCompare(b.slug));
}

/** 合并结果 */
export interface MergeResult {
  ok: boolean;
  log: string[];
}

/** 合并项目记忆 fromSlug → toSlug（原始块迁移保 id/时间戳；源目录归档至 recovery/orphan-merge-<ts>/）；confirm 必须为 true */
export async function mergeProject(
  memDir: string,
  fromSlug: string,
  toSlug: string,
  confirm: boolean,
): Promise<MergeResult> {
  // 路径安全：slug 入参消毒（工具参数来自 LLM，未消毒的 ".." 可逃逸 projects/ 目录）
  fromSlug = sanitizeProjectSlug(fromSlug);
  toSlug = sanitizeProjectSlug(toSlug);
  if (fromSlug === toSlug) {
    return { ok: false, log: [`merge refused: fromSlug and toSlug are the same ("${fromSlug}").`] };
  }
  if (!confirm) {
    return {
      ok: false,
      log: [
        `merge refused: confirm=true required. Plan: move all entries of "${fromSlug}" into "${toSlug}" (per section, original ids/timestamps preserved), then archive ${fromSlug}/ under recovery/orphan-merge-<ts>/.`,
      ],
    };
  }
  const release = await acquireCrossProcessFileLock(join(memDir, "projects", ".merge-workflow"), {
    staleMs: 10 * 60_000,
  });
  try {
    const from = projectMemoryPath(memDir, fromSlug);
    const target = projectMemoryPath(memDir, toSlug);
    const content = await readFileSafe(from);
    if (!content.trim()) {
      return { ok: false, log: [`merge failed: source project "${fromSlug}" not found or empty.`] };
    }

    // Retry-safe append: a previous attempt may have copied entries before a
    // source-directory rename failed. Preserve matching ids exactly and refuse
    // the astronomically rare but unsafe same-id/different-content collision.
    const sourceEntries = parseMemoryDocument(content);
    const targetById = new Map(parseMemoryDocument(await readFileSafe(target)).map((entry) => [entry.id, entry]));
    for (const entry of sourceEntries) {
      const existing = targetById.get(entry.id);
      if (existing && existing.content !== entry.content) {
        return {
          ok: false,
          log: [`merge failed safely: entry id collision "${entry.id}" has different content in "${toSlug}"; no source files were moved.`],
        };
      }
    }
    const missingBySection = new Map<string, string[]>();
    for (const entry of sourceEntries) {
      if (targetById.has(entry.id)) continue;
      const section = entry.section === "leading" ? PROJECT_SECTIONS.background : entry.section;
      const blocks = missingBySection.get(section) ?? [];
      blocks.push(entry.raw);
      missingBySection.set(section, blocks);
    }
    for (const [section, blocks] of missingBySection) {
      await appendToSection(target, section, blocks.join("\n"));
    }

    // Source data remains recoverable after a successful merge.
    const ts = localStamp().replace(/[-: ]/g, "");
    const recoveryName = `orphan-merge-${ts}-${randomUUID().slice(0, 8)}`;
    const dest = join(memDir, "recovery", recoveryName, fromSlug);
    await fs.mkdir(dirname(dest), { recursive: true });
    await fs.rename(join(memDir, "projects", fromSlug), dest);
    return {
      ok: true,
      log: [
        `merged "${fromSlug}" → "${toSlug}": ${sourceEntries.length} entries moved; source archived to recovery/${recoveryName}/${fromSlug}.`,
      ],
    };
  } finally {
    await release();
  }
}

/* ============================== 冷启动导入（v2 item 5） ============================== */

/** 本地时间戳（YYYY-MM-DD HH:mm:ss，与条目元数据同格式） */
export function localStamp(d: Date = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 导入结果（供 dry-run / 完成报告） */
export interface ImportResult {
  log: string[];
  total: number;
}

/** 幂等标记前缀（`<!-- imported-from: <srcKey> @<ts> -->`） */
const IMPORT_MARKER_PREFIX = "imported-from:";

function importedEntryId(srcKey: string, sourceId: string, content: string, forceNonce: string): string {
  return `imp-${createHash("sha256").update(`${srcKey}\0${sourceId}\0${content}\0${forceNonce}`).digest("hex").slice(0, 16)}`;
}

function buildImportedEntryBlock(
  srcKey: string,
  sourceId: string,
  content: string,
  forceNonce: string,
): { id: string; block: string } {
  const id = importedEntryId(srcKey, sourceId, content, forceNonce);
  return {
    id,
    block: `\n<!-- ${localStamp()} [${id}] -->\n${sanitizeEntryContent(content).trim()}\n`,
  };
}

async function hasImportMarker(file: string, srcKey: string): Promise<boolean> {
  const content = await readFileSafe(file);
  return content.includes(`${IMPORT_MARKER_PREFIX} ${srcKey}`);
}

async function writeImportMarker(file: string, srcKey: string): Promise<void> {
  await appendFileQueued(file, `\n<!-- imported-from: ${srcKey} @${localStamp()} -->\n`);
}

async function readFileSafe(p: string): Promise<string> {
  try {
    return await fs.readFile(p, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return "";
  }
}

/** 导入 pi 记忆（~/.pi/agent/memory）：全局 → MEMORY.md 手动区；项目 → 对应 slug 分节落位。条目 id 全部重生成。 */
export async function importPiMemory(
  memDir: string,
  piDir: string,
  opts: { slugs?: string[]; force?: boolean; dryRun?: boolean } = {},
): Promise<ImportResult> {
  const log: string[] = [];
  let total = 0;
  const dry = opts.dryRun === true;
  const force = opts.force === true;
  const forceNonce = force ? randomUUID() : "";
  const release = dry
    ? null
    : await acquireCrossProcessFileLock(join(memDir, ".import-workflow"), { staleMs: 10 * 60_000 });

  try {
  // 全局 pi 记忆 → MEMORY.md 手动区（分区节之前）；指定 slugs 时只导项目
  const onlyProjects = opts.slugs !== undefined;
  if (!onlyProjects) {
    const piGlobal = await readFileSafe(join(piDir, "MEMORY.md"));
    if (piGlobal.trim()) {
      const srcKey = "pi/global";
      if (!force && (await hasImportMarker(join(memDir, "MEMORY.md"), srcKey))) {
        log.push("pi/global: already imported (skip; force to re-import)");
      } else {
        const entries = parseEntries(piGlobal);
        if (!dry) {
          const banner = `<!-- imported-from: ${srcKey} @${localStamp()} -->\n#work_fact [pi import] 以下为从 pi-memory 导入的全局记忆\n`;
          const blocks = entries
            .map((entry) => buildImportedEntryBlock(srcKey, entry.id, entry.content, forceNonce).block)
            .join("\n");
          await appendBeforeSection(join(memDir, "MEMORY.md"), GLOBAL_SECTIONS.auto, `\n${banner}${blocks}`);
        }
        log.push(`pi/global: ${entries.length} entries → MEMORY.md (manual area)`);
        total += entries.length;
      }
    }
  }

  // 项目级 pi 记忆 → projects/<slug>/MEMORY.md 分节落位
  const projectsDir = join(piDir, "projects");
  const slugs = opts.slugs ?? (await fs.readdir(projectsDir).catch(() => [] as string[]));
  for (const slug of slugs) {
    // 路径安全：拒绝含分隔符/父目录引用的 slug（opts.slugs 来自工具入参）
    if (slug.includes("/") || slug.includes("\\") || slug.includes("..")) {
      log.push(`pi/${slug}: invalid slug (skipped)`);
      continue;
    }
    const piFile = join(projectsDir, slug, "MEMORY.md");
    const content = await readFileSafe(piFile);
    if (!content.trim()) {
      log.push(`pi/${slug}: no MEMORY.md found`);
      continue;
    }
    const target = projectMemoryPath(memDir, slugify(slug));
    const srcKey = `pi/${slugify(slug)}`;
    if (!force && (await hasImportMarker(target, srcKey))) {
      log.push(`pi/${slug}: already imported (skip; force to re-import)`);
      continue;
    }
    const bySection = parseEntriesBySection(content);
    const existingIds = new Set(parseEntries(await readFileSafe(target)).map((entry) => entry.id));
    let count = 0;
    const sectionSummary: string[] = [];
    for (const [header, entries] of bySection) {
      const section = header === "leading" ? PROJECT_SECTIONS.background : header;
      const imported = entries
        .map((entry) => buildImportedEntryBlock(srcKey, entry.id, entry.content, forceNonce))
        .filter((entry) => force || !existingIds.has(entry.id));
      sectionSummary.push(`${section}×${imported.length}`);
      if (!dry) {
        if (imported.length) await appendToSection(target, section, imported.map((entry) => entry.block).join("\n"));
        for (const entry of imported) existingIds.add(entry.id);
      }
      count += imported.length;
    }
    if (!dry) await writeImportMarker(target, srcKey);
    total += count;
    log.push(`pi/${slug}: ${count} entries → ${sectionSummary.join(", ")}`);
  }

  return { log, total };
  } finally {
    if (release) await release();
  }
}

/** 导入项目 AGENTS.md（按 ## 顶级节 → 决策与约定 条目） */
export async function importAgentsMd(
  memDir: string,
  projectRoot: string,
  opts: { force?: boolean; dryRun?: boolean; targetSlug?: string } = {},
): Promise<ImportResult> {
  const dry = opts.dryRun === true;
  const force = opts.force === true;
  const forceNonce = force ? randomUUID() : "";
  const release = dry
    ? null
    : await acquireCrossProcessFileLock(join(memDir, ".import-workflow"), { staleMs: 10 * 60_000 });
  try {
  const agentsFile = join(projectRoot, "AGENTS.md");
  const raw = await readFileSafe(agentsFile);
  if (!raw.trim()) {
    return { log: [`memory_import: no AGENTS.md found at ${agentsFile}.`], total: 0 };
  }
  const target = projectMemoryPath(memDir, opts.targetSlug ?? slugify(basename(projectRoot)));
  const srcKey = "agents_md";
  if (!force && (await hasImportMarker(target, srcKey))) {
    return { log: ["AGENTS.md: already imported (skip; force to re-import)"], total: 0 };
  }

  const blocks: Array<{ sourceId: string; content: string }> = [];
  // 按 ## 顶级节拆分（容忍 `## 标题` 与 `##标题` 两种格式）；首个块若无 ## 前缀（如 # 标题）则跳过
  const sections = raw.split(/^##\s*/m);
  for (const sec of sections) {
    const lines = sec.split("\n");
    const title = lines[0]?.trim() ?? "";
    if (!title || title.startsWith("#")) continue;
    const body = lines.slice(1).join("\n").trim().slice(0, 500);
    if (!body) continue;
    blocks.push({ sourceId: `${title}\0${body}`, content: `#work_fact [AGENTS.md import] ${title}: ${body}` });
  }
  if (!blocks.length) {
    return { log: [`memory_import: no importable ## sections in ${agentsFile}.`], total: 0 };
  }

  let importedCount = blocks.length;
  if (!dry) {
    const existingIds = new Set(parseEntries(await readFileSafe(target)).map((entry) => entry.id));
    const imported = blocks
      .map((entry) => buildImportedEntryBlock(srcKey, entry.sourceId, entry.content, forceNonce))
      .filter((entry) => force || !existingIds.has(entry.id));
    importedCount = imported.length;
    if (imported.length) {
      await appendToSection(target, PROJECT_SECTIONS.decisions, imported.map((entry) => entry.block).join("\n"));
    }
    await writeImportMarker(target, srcKey);
  }
  return {
    log: [`${agentsFile}: ${importedCount} sections → ${target} (${PROJECT_SECTIONS.decisions})`],
    total: importedCount,
  };
  } finally {
    if (release) await release();
  }
}

/** 构建条目块（时间戳注释 + 内容）；剥离内容中形似条目元数据的行，防止伪造条目边界破坏解析 */
export function buildEntryBlock(timestamp: string, content: string): string {
  const sanitized = sanitizeEntryContent(content);
  return `\n<!-- ${timestamp} [${shortId()}] -->\n${sanitized.trim()}\n`;
}

/** Remove forged metadata and escape exact reserved headings without silently deleting user text. */
export function sanitizeEntryContent(content: string): string {
  return content
    .split("\n")
    .filter((line) => !ENTRY_META.test(line.trim()))
    .map((line) => KNOWN_SECTIONS.has(line.trim()) ? line.replace("##", "\\##") : line)
    .join("\n");
}

/** 8 位十六进制短 id（随机）：跨进程/同毫秒写入不碰撞（多 opencode 实例共享记忆库场景） */
function shortId(): string {
  return randomUUID().replace(/-/g, "").slice(0, 8);
}

/** 读项目记忆路径 */
export function projectMemoryPath(memDir: string, slug: string): string {
  return join(memDir, "projects", sanitizeProjectSlug(slug), "MEMORY.md");
}

/** 按 id 原位替换条目内容（裁决 update 用）；找不到返回 false */
export async function updateEntry(file: string, id: string, newContent: string): Promise<boolean> {
  return withFileQueue(file, async () => {
    let content = "";
    try {
      content = await fs.readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
    const lines = content.split("\n");
    let found = false;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].trim().match(ENTRY_META);
      if (m && m[1] === id) {
        const block: string[] = [lines[i], ...sanitizeEntryContent(newContent).split("\n")];
        let end = lines.length;
        for (let j = i + 1; j < lines.length; j++) {
          if (lines[j].trim().match(ENTRY_META) || isStructuralSection(lines, j, true)) {
            end = j;
            break;
          }
        }
        lines.splice(i, end - i, ...block);
        found = true;
        break;
      }
    }
    if (!found) return false;
    await atomicWriteUnlocked(file, lines.join("\n"));
    return true;
  });
}
