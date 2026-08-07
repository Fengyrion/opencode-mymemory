# 二期技术实现方案与测试验证方案（固化版 v1.0）

> 状态：**批次 1-4 代码与发布工程完成；两轮第三方深度 review 已补齐跨进程一致性、崩溃恢复、有界性能、`/mymem*` 配置 UX 与 GitHub 社区/供应链工程。远端 CI、仓库设置、tag 与 Release 只能在创建 GitHub 仓库后执行。** · 更新日期：2026-08-07
> 基线：一期 v0.1.0 完成（src 3 文件 1441 行，28/28 测试绿，tsc 零错误，真实环境验证通过）
> 约束：**二期完成后才进行 GitHub 发布**，本方案含发布工程（第 10 项），全部实现以满足公开发布标准为准。
> 当前验证：`bun run check` 为 150 pass / 10 个预期 skip / 0 fail，strict typecheck 与构建全绿；`RUN_LLM=1` 真实 LLM 为 10/10（2026-08-06）；frozen-lockfile 干净安装复现同一结果；OpenCode CLI 1.18.14 已在隔离 XDG 配置中从 Release 单文件加载全部 13 个工具与 9 个 `/mymem*` 命令名且零宿主错误。Dependabot 与 CodeQL 已配置；Bun 1.3.14 本地漏洞扫描需要另配第三方 scanner，不把“漏洞为 0”作为未经复现的发布结论。完整交接见 [`RELEASE-HANDOFF-v0.2.0.md`](RELEASE-HANDOFF-v0.2.0.md)。

## 0. 第三方 review 修订（优先于本文历史设计）

以下规则覆盖后文中与之冲突的早期方案：

- SDK 响应统一兼容当前 `{ data, error }` 与旧式裸对象；项目主身份使用 `PluginInput.project.id`，目录仅提供可读前缀。
- idle 使用持久化内容哈希 cursor + session in-flight；成功空结果推进，传输/解析失败不推进；插件 `dispose` 等待后台任务。
- 自动远程处理隐私默认关闭：`extraction.enabled=false`。它统一控制 idle 提炼、退出总结、画像、结构化 handoff 与自动压缩；手工本地记忆工具不受影响。
- 自动归档默认关闭；启用后也不得归档无有效时间戳、任何 `work_method`、任何 `work_task` 或 90 天内的决策。`ARCHIVE.md` 在 v0.2 可读/搜索，支持显式 unarchive；仅唯一完全匹配的重现候选可自动恢复。
- 项目旧目录只提供 plan + `confirm=true` 显式迁移；存在新旧冲突时拒绝自动合并。
- Skill promote 改为 proposal hash 两阶段确认，验证证据、官方名称规则、YAML 转义和多根目录冲突；demote/restore 路径闭环。
- 画像 update 要求证据时间晚于目标画像；所有动作被拒时不推进 `lastGlobalEntryTs`，仅记录 20h 退避诊断。
- 同文件 read-modify-write 使用进程内队列、跨进程排他锁与原子替换；idle、导入、合并、压缩、画像、unarchive 和 Skill 变更另有工作流锁及崩溃恢复。

---

## 1. 背景与基线

### 1.1 一期现状（代码事实）

```
src/
  mymemory.ts   972 行  插件入口：hooks（system.transform 注入 / session.compacting / idle 管线）+ 8 工具
  store.ts      193 行  slug 解析、条目解析(parseEntries)、分节追加(appendToSection, 原子写)、原位更新(updateEntry)
  distiller.ts  276 行  凭证解析、健壮 JSON 解析、提炼/裁决 prompt 与调用、truncateTail
tests/  4 文件，25 单元(离线) + 3 集成(RUN_LLM=1)
```

关键机制：stable 快照注入（16K 上限，检查点刷新）；噪音闸门（<3 用户消息或 <200 字符跳过提炼）；提炼四类 + priority(<70 丢弃)；裁决 new/update/skip；项目记忆四节分（项目背景/决策与约定/方法与经验/进度与待办）；全局条目混合追加在 MEMORY.md；原子写入（tmp+rename）；全链路静默降级。

### 1.2 二期范围

原 9 项扩展点，经 K3-256K 评估后调整为 **10 项**（第 7 项替换、新增第 10 项发布工程），分 4 批实施。

### 1.3 决策记录（2026-08-06 用户拍板）

| 决策点 | 结论 |
|---|---|
| D1 qmd 语义搜索 | **替换为纯 TS BM25 检索**（src/bm25.ts，零外部依赖、离线、跨平台无风险）；qmd 向量检索降级为三期可选项 |
| D2 记忆压缩 | **分层混合方案**：①在线会话内压缩（compacting）→ 生成式为主 + 两个补丁（压缩前强制产物落盘归档兜底 + 摘要强制结构化）；②跨会话长期记忆压缩 → **归档式存储 + 生成式提取混合**（条目原文归档可逆 + LLM 生成结构化 digest） |
| D3 Skill 落盘位置 | `~/.config/opencode/skills/`（opencode 原生加载，提升后即一等公民 Skill），必须过用户确认闸门 |
| D4 L3 画像更新策略 | **慢速聚合 + 证据门槛**（同一偏好 ≥2 个独立日期出现才写入；~每日上限；只 add/update 不 delete） |

---

## 2. 架构演进总览

```
src/
  mymemory.ts   现有 + 分区写入切换 + 分段提炼接入 + memory_import/memory_projects/memory_skill 3 新工具
                + 画像注入节 + 压缩触发 + codegraph 开关 + BM25 接入(memory_search/裁决裁剪)
  store.ts      现有 + GLOBAL_SECTIONS(## 自动提炼) + removeEntries() + ARCHIVE 读写
  distiller.ts  现有 + extractMemoriesSegmented() + 画像聚合 prompt/解析 + 归档选择/digest prompt/解析
                + 结构化 handoff prompt + Skill 检测 prompt/解析
  bm25.ts       【新增】CJK bigram + 拉丁分词、BM25 排序、按文件懒建索引、写入失效
tests/
  现有 4 文件 + store/distiller 扩充 + bm25.test.ts + import.test.ts + projects.test.ts
  + profile.test.ts + compress.test.ts + skill.test.ts（目标 73~88 项）
```

运行时数据新增：

```
~/.opencode-memory/
  PROFILE.md                 # 【新】L3 画像（三节：偏好 / 习惯与工作方式 / 领域与项目关注）
  .state.json                # 【新】{ lastProfileAggregation: ISO }（聚合节律持久化）
  projects/<slug>/ARCHIVE.md # 【新】归档条目（原文，按月分节）+ 顶部 digest 条目
  skills-registry.json       # 【新】{ skills: [{name,path,promotedAt,sourceEntryIds,status}] }
~/.config/opencode/skills/<name>/SKILL.md   # 【新】提升的技能（memory_skill promote 写入）
```

---

## 3. 批次计划与依赖

```
批次1（~1.5d，低风险基建）:  8 全局分区 ✅ → 4 分段提炼 ✅ → 5 冷启动导入 ✅ → 9 孤儿清理 ✅（2026-08-06，61/61 + RUN_LLM 5/5 + pi 导入验收）
批次2（~2d，记忆治理）:      3 混合压缩 ✅ → 1 L3 画像 ✅ → 6 codegraph 开关 ✅（2026-08-06，90/90 + RUN_LLM 8/8）
批次3（~2d，能力跃迁）:      2 Skill 资产 ✅（实验门通过，3 候选 ~8/10）+ 7' BM25 检索 ✅（2026-08-06，110/110 + RUN_LLM 10/10）
批次4（~0.5-1d，发布工程）:  10 单文件构建/CI/CodeQL/Release attestation/社区文档/安全清扫 ✅ · 远端执行 ⛔ 待仓库 URL、git 身份与公私设置 → v0.2.0
```

依赖关系（技术硬约束）：
- **8 先于 3 和 1**：分区改变 MEMORY.md 结构，压缩归档与画像聚合都读全局条目，后做会返工。
- **4 先于 1**：分段提炼改造提炼入口，画像聚合复用同一管线变体。
- **2 的运行时条件**：需积累足够 work_method 条目（≥10 条）才能过实验门；代码上独立。
- 每批结束：全量测试绿 + tsc 零错误 + 真实验收通过，才进入下一批。

---

## 4. 逐项详细技术方案

### 批次 1

---

#### 【项 8】全局记忆分区

**目标**：MEMORY.md 内手动条目与自动提炼 global 条目分区管理，结束混合追加。

**改动**：
- `store.ts`：新增 `GLOBAL_SECTIONS = { auto: "## 自动提炼" }`；`KNOWN_SECTIONS` 扩展为 `PROJECT_SECTIONS ∪ GLOBAL_SECTIONS`（节边界判定对两类文件都正确）。
- `mymemory.ts` `applyDistillation()` globCands 分支：`appendEntry(MEMORY_FILE, ...)` → `appendToSection(MEMORY_FILE, "## 自动提炼", buildEntryBlock(now, ...))`。update 分支不变（`updateEntry` 按 id 定位，天然跨节）。
- 注入不变：`buildSnapshot()` 仍整文件 middle 截断 4K。
- 迁移策略：**不做数据迁移**——既有条目位于节上方，天然归为"手动区"；新自动条目进 `## 自动提炼`。

**测试**（store.test.ts 扩充，5-6 项）：自动条目落入节内；既有手动条目不受影响；节不存在时自动创建；`## 自动提炼` 参与节边界判定（条目内容含 "## " 不误判）；updateEntry 跨节原位更新。

**验收**：真实会话提炼 global 条目后，MEMORY.md 出现 `## 自动提炼` 节且手动条目原样在前。

**工作量**：60-100 行。

---

#### 【项 4】分段提炼

**目标**：会话 >30K 字符时分段提炼，解决"只提炼尾部、早期决策漏提"。

**改动**：
- `distiller.ts` 新增 `extractMemoriesSegmented(creds, text)`：
  - `text.length <= DISTILL_MAX_CHARS(30000)` → 直接委托 `extractMemories`。
  - 否则切分：`SEGMENT_CHARS = 25000`，`SEGMENT_OVERLAP = 2500`（10% 重叠防上下文断裂），逐段调 `extractMemories`；**单段失败不中断**（catch 收集其余段结果）。
  - 合并候选后按 priority 降序截断至 `MAX_JUDGE_CANDIDATES = 10`（防长会话裁决输入膨胀）。
- `mymemory.ts` `runAutoMemory()`：`extractMemories(creds, truncateTail(text, DISTILL_MAX_CHARS))` → `extractMemoriesSegmented(creds, text)`（不再尾部截断，全文本内部分段）。
- 段间重复条目由现有裁决天然去重（设计既有，不新增去重逻辑）。

**测试**（distiller.test.ts 扩充，6-8 项）：切分边界与重叠正确；≤30K 直通；>30K 多次调用合并；单段失败隔离；priority 截断至 10；集成（mock LLM，60K 会话 → 全管线 → 断言落盘）。

**验收**：构造 >30K 真实会话（或 fixture 重放），早期决策条目出现在项目记忆。

**工作量**：100-150 行。

---

#### 【项 5】冷启动导入

**目标**：导入 pi 记忆资产（`~/.pi/agent/memory/`）与项目 AGENTS.md，零成本继承历史。

**改动**：新工具 `memory_import`，args：`{ source: "pi" | "agents_md", piSlug?: string, dryRun?: boolean }`。
- **source=pi**：
  - 项目级：读 `~/.pi/agent/memory/projects/<piSlug>/MEMORY.md`（piSlug 缺省 = 当前会话项目 slug）。pi 与本项目四节格式同源 → 按节解析，条目用 `buildEntryBlock` **重新生成 id** 后经 `appendToSection` 落入对应节。
  - 全局级：读 `~/.pi/agent/memory/MEMORY.md` → 追加到 MEMORY.md 顶部手动区，带横幅注释 `<!-- imported-from: pi/global @<ts> -->`。
  - 幂等：目标文件写入标记条目 `<!-- imported-from: pi/<slug> @<ts> -->`；同源重复导入跳过（`force: true` 除外）。
- **source=agents_md**：读当前 git 根 `AGENTS.md`，按 `/^## /m` 顶级节拆分，每节一条 `#work_fact [AGENTS.md import] <节标题>: <内容(≤500字符)>`，落入 `## 决策与约定`。
- `dryRun: true`（默认建议先跑）只返回导入计划（各节条目数），不写盘。

**测试**（新 import.test.ts，6-8 项）：pi 项目导入分节正确；id 全部重生成；二次导入幂等跳过；AGENTS.md 节拆分；dryRun 零写入；源缺失时友好报错不抛异常。

**验收**：在真实项目会话中执行 `memory_import source=pi`，pi 项目记忆完整落位且注入可见。

**工作量**：120-160 行。

---

#### 【项 9】孤儿项目清理

**目标**：项目改名/移动后产生孤儿 slug 目录，提供报告与合并工具。

**改动**：新工具 `memory_projects`，args：`{ action: "report" | "merge", fromSlug?, toSlug?, confirm?: boolean }`。
- **report**（默认，只读）：遍历 `projects/`，输出每个 slug 的条目数、字节数、最后写入时间；>60 天未写入的标记 `suspect`。
- **merge**：`fromSlug → toSlug`：逐节 `parseEntries` 源文件，**保留原时间戳与 id**（原始块移动，保审计 fidelity）经 `appendToSection` 写入目标；完成后源目录移至 `recovery/orphan-merge-<ts>/<fromSlug>/`（可逆）。**必须 `confirm: true`**，否则拒绝并返回将执行的计划。

**测试**（新 projects.test.ts，5-7 项）：report 统计准确；merge 条目落节正确且保留原 id/时间戳；源目录归档至 recovery；无 confirm 拒绝执行；slug 不存在友好报错。

**验收**：构造两个项目目录 → merge → 目标完整、源在 recovery 可还原。

**工作量**：100-150 行。

---

### 批次 2

---

#### 【项 3】混合记忆压缩（D2 定制方案）

**A. 会话内压缩加固（生成式 + 两补丁）**

改动 `experimental.session.compacting` hook：
- **补丁①（压缩前强制产物落盘，归档兜底）**：hook 内若能取到 sessionID → `client.session.messages` 拉取 → `extractConversationText` → 调**结构化 handoff LLM**（新 `HANDOFF_SYSTEM_PROMPT`，max_tokens 1200，timeout 60s）→ 结果以 `## Pre-compact Archive` 条目追加当日日志（产物/决策/状态原文落盘，压缩有损也不丢）。LLM 失败/无凭证 → 回退现有静态 handoff（scratchpad 未完成项 + 最近 15 行日志），兜底不断链。
- **补丁②（摘要强制结构化）**：handoff 输出必须含固定四节 `### Decisions / ### Artifacts / ### Open State / ### Next Steps`；代码校验四节标题齐全，缺一重试一次，再失败回退静态 handoff。
- `output.context` 仍只推一行指针（不占压缩后上下文）。

**B. 跨会话长期记忆压缩（归档式存储 + 生成式提取混合）**

触发：`runAutoMemory` 末尾检查项目 MEMORY.md 字符数 > `COMPRESS_TRIGGER_CHARS = 12000`（`auto-memory.json` 可配 `compression.enabled/triggerChars`，隐私默认关闭）；`/mymem-compr now` 可跳过自动开关与字符阈值，显式运行一次仍受全部安全护栏约束的归档。
- **Step 1 归档选择（只选不写）**：`ARCHIVE_SELECT_PROMPT` 输入全部条目（id + 日期 + 前 200 字符），输出 JSON：`[{id, reason}]`。prompt 硬规则：优先已 superseded 进度、已解决任务、过时事实；**永不归档**：决策与约定、方法与经验、未解决任务。代码护栏：结果 ∩ 现有 id；单次归档 ≤ 总条目 30%；LLM/解析失败 → 整体放弃零写入。
- **Step 2 原文归档（可逆）**：选中条目**原样**（原时间戳原 id）移入 `projects/<slug>/ARCHIVE.md`，按 `## YYYY-MM` 月节归位；`store.ts` 新增 `removeEntries(file, ids[])`（原子写）从 MEMORY.md 移除。
- **Step 3 生成式提取 digest**：对被移条目**全文**调 `ARCHIVE_DIGEST_PROMPT`，输出结构化 `### Decisions / ### Facts / ### Resolved` digest，作为单条新条目写 ARCHIVE.md 顶部（检索友好）。
- **Step 4 指针**：MEMORY.md `## 项目背景` 维护唯一指针条目 `#work_fact 早期记忆已归档至 ARCHIVE.md（<date>，<n> 条）`；已存在则 `updateEntry` 原位更新（按内容特征匹配）。

**测试**（新 compress.test.ts + distiller 扩充，10-14 项）：选择 JSON 解析与 30% 护栏；永不归档规则（mock 违规输出被过滤）；原文移动保时间戳/id；removeEntries 原子正确；digest 落 ARCHIVE 顶部；指针唯一且原位更新；阈值触发；LLM 失败零写入；compacting 结构化 handoff 四节齐全；LLM 失败回退静态。

**验收**：构造 >12K 项目记忆 fixture → idle 触发 → MEMORY.md 瘦身、ARCHIVE.md 含原文+digest、指针存在；真实压缩会话前日志出现 Pre-compact Archive。

**工作量**：180-260 行。

---

#### 【项 1】L3 用户画像（慢速聚合 + 证据门槛）

**目标**：跨项目偏好/习惯自动维护为 PROFILE.md，注入优先级最高；与 global 条目分层：**global 是原始层，PROFILE 是聚合层**。

**存储**：`~/.opencode-memory/PROFILE.md`，条目格式同 MEMORY.md（时间戳+id），三节：`## 偏好 / ## 习惯与工作方式 / ## 领域与项目关注`。

**聚合触发**（`runAutoMemory` 提炼之后，全部满足才执行）：
1. 距上次聚合 >20h（持久化 `~/.opencode-memory/.state.json` 的 `lastProfileAggregation`）；
2. 全局条目自上次聚合后有新增/更新（比较最大条目时间戳）；
3. 凭证可用。

**聚合调用**：`PROFILE_AGGREGATE_PROMPT` 输入 PROFILE 现有条目 + 全局条目（id/日期/内容），输出 `[{action: "add"|"update"|"keep", section, target_id?, content, evidence_ids: []}]`。
**代码硬规则**（不依赖模型自觉）：
- `add`：`evidence_ids` ≥2 且对应条目**日期前缀（YYYY-MM-DD）不同**，否则丢弃（证据门槛，防单次会话横跳）；
- `update`：`target_id` 必须存在且有 ≥1 条新证据；
- **无 delete 动作**（模型输出 delete 直接过滤）；
- 单次动作 ≤5；解析失败整体放弃。

**注入**：`buildSnapshot()` 新增 PROFILE 节，顺序最前：`profile(1500) → scratchpad(2000) → project(4000) → today(2500) → memory(4000) → yesterday(2000)`，`LIMIT.total` 仍 16000（重分配：dailyToday 3000→2500，dailyYesterday 3000→2000，新增 profile 1500）。空 PROFILE 不占位。

**测试**（新 profile.test.ts，10-14 项）：证据 ≥2 不同日期才 add（同日两条被拒）；update 目标校验；delete 过滤；≤5 截断；节律闸门（20h 内不重复）；无新全局跳过；注入顺序与 1500 上限；横跳场景（冲突候选被拒）。

**验收**：真实使用数日（或构造两日全局条目 fixture），PROFILE.md 出现稳定偏好条目且注入在最前。

**工作量**：220-300 行。

---

#### 【项 6】codegraph 对接（config 开关，默认关）

**改动**：`auto-memory.json` 支持 `{ "injection": { "codegraphHint": true } }`（默认 false）；开启且有 slug 时，`buildSnapshot()` 项目记忆节末尾追加一行 `> codegraph MCP available: query impact/callers before edits.`。不占默认快照预算。

**测试**（3-4 项）：默认关闭无此行；开启后出现；无 slug 不出现。

**工作量**：40-70 行。

---

### 批次 3

---

#### 【项 2】Skill 资产提升（用户确认闸门 + 原生 skills 目录）

**Phase 0 实验门（go/no-go）**：从真实存储取 ≤10 条 work_method → 检测 prompt 产出候选 → 人工评审 ≥7/10 合理 → 继续开发；不合格则调 prompt 重试一轮，仍不合格**暂缓本项**（其余批次不受影响）。

**改动**：
- 注册表 `~/.opencode-memory/skills-registry.json`：`{ skills: [{ name, path, promotedAt, sourceEntryIds, status: "active"|"demoted" }] }`。
- 新工具 `memory_skill`，action：`scan | propose | promote | demote | list`。
  - **scan/propose**：收集全部 work_method（项目+全局，去重）→ `SKILL_DETECT_PROMPT` 聚类 → 候选 `[{ name, description, body, evidence_ids, reuse_count }]`；propose 只返回不落盘。
  - **promote**：生成 `SKILL.md`（frontmatter name/description + 正文 + 溯源注释 `<!-- promoted-from: <ids> -->`）。**写入前三重校验**：①name slug 与现有 skills 目录及注册表均不冲突；②frontmatter 可解析；③正文 ≥200 字符。原子写入 `~/.config/opencode/skills/<name>/SKILL.md`（mkdir -p，tmp+rename），注册表登记。**永不覆盖注册表之外的目录**（防误碰用户手写 skill）。用户确认：promote 是显式工具调用，天然人工闸门；scan/propose 无写盘。
  - **demote**：仅注册表内 skill → 目录改名 `<name>.demoted-<ts>`（可逆），状态置 demoted。
- 提示：`memory_status` 在 work_method ≥15 条时提示可 scan。

**测试**（新 skill.test.ts，12-16 项）：检测 JSON 解析；promote 落盘且 SKILL.md 合法；三类校验各自拒绝路径；外来目录不被覆盖；注册表完整性；demote 可逆；evidence_ids 记录。

**验收**：实验门通过 → 对真实 work_method 跑 propose → 人工确认 1 条 promote → 新会话中该 skill 可被 opencode 原生加载使用。

**工作量**：300-380 行。

---

#### 【项 7'】BM25 检索升级（替代 qmd，D1）

**改动**：新文件 `src/bm25.ts`。
- **分词**：拉丁 `[a-z0-9_]+` 小写分词；CJK（`[\u4e00-\u9fff]` 连续段）bigram（单字兜底）。混合文本两用。
- **索引**：`Map<filePath, Index>` 内存索引，按文件懒构建；写入点（appendToSection/updateEntry/removeEntries/appendEntry）调用 `invalidate(file)`。k1=1.5，b=0.75。
- **memory_search**：子串过滤 → BM25 top 10（零分/空索引回退子串），输出格式不变。
- **裁决裁剪**：`applyDistillation` 中 project 或 global 条目 >40 时，以候选内容为 query 做 BM25 预排序，各取 top 25 送裁决（裁决输入随记忆增长有界）。

**测试**（新 bm25.test.ts + distiller 扩充，8-12 项）：CJK bigram；拉丁分词；fixture 下相关条目排在噪声前；写入后索引失效重建；零分回退子串；>40 条裁决裁剪 top 25；空语料。

**验收**：中文记忆库（≥50 条）fixture 下检索命中率显著优于子串匹配；真实 `memory_search` 输出排序合理。

**工作量**：130-180 行。

---

### 批次 4

---

#### 【项 10】发布工程（GitHub Release Readiness）

**仓库与提交**：
- 首次 commit：当前全树（message: `v0.1.0: explicit memory tools + auto-distillation pipeline (28 tests)`），此后按批次/feature 提交，信息遵循 `type: summary` 约定。
- 安全清扫：grep 密钥模式（`sk-`、apiKey 字面值）；测试 fixture 隐私清扫（禁止出现 `C:\Users\<user>` 等个人路径，一律 `os.tmpdir()`）；`.gitignore` 审计（node_modules、*.log、dist）。

**CI**（`.github/workflows/ci.yml`）：
- 触发：push + PR；matrix：`os: [ubuntu-latest, windows-latest]`。
- 步骤：`oven-sh/setup-bun@v2` → `bun install --frozen-lockfile` → `bun run typecheck` → `bun test tests/`（单元；不设 RUN_LLM，集成测试在 CI 自动跳过并保持跳过计数可见）。

**文档**：
- README：补 CI badge、License badge、版本 badge；二期特性段落（画像/归档压缩/导入/BM25/Skill）；`docs/ROADMAP-v2.md` 即本文档。
- `CHANGELOG.md`：0.1.0（一期）→ 0.2.0（二期 10 项）条目。
- `CONTRIBUTING.md` 简版：测试命令、代码约定（禁 `as any`/@ts-ignore、原子写入、静默降级、工具输出中英文规范）。

**发布**：
- 门禁（§6.4）全过后：版本 bump `0.2.0` → git tag `v0.2.0` → GitHub Release（notes 摘 CHANGELOG）→ 仓库 topics：`opencode, plugin, memory, persistent-memory`。
- **待用户 3 项决策（发布前提供即可）**：①git author name/email；②仓库名（默认 `opencode-mymemory`）；③public 还是 private（建议 public，Issues 开、Discussions 关）。

**工作量**：0.5-1 天。

---

## 5. 三期开口项（明确不做）

- qmd 向量语义检索（BM25 不够用且记忆膨胀真实发生时再启，复用 pi-memory Windows shim 经验）
- 多设备记忆同步、Web 管理界面、团队共享记忆

---

## 6. 总体测试验证方案

### 6.1 测试金字塔

| 层 | 范围 | 方式 | 数量目标 |
|---|---|---|---|
| L1 单元 | 纯函数/存储层/解析/分词/闸门/校验 | bun test，离线，临时目录隔离 fs | 现有 25 → **73~88** |
| L2 集成 | 提炼→裁决→落盘→注入全管线；压缩；画像聚合 | mock fetch（LLM 拦截）+ fixture 会话 | 现有 3 → **8~12** |
| L3 真实验收 | RUN_LLM=1 真实 LLM 端到端 + 真实环境 dogfood | 本地手动，每批一次 | 每批 1 次 |
| L4 CI 门禁 | 单元 + typecheck，ubuntu + windows 双平台 | GitHub Actions | 每次 push |

### 6.2 各批次退出标准

- **B1**：新增 ~22-29 测试全绿；真实 `memory_import source=pi` 落位正确；>30K fixture 分段提炼早期决策不丢。
- **B2**：新增 ~23-32 测试全绿；>12K fixture 触发归档全链路（原文+digest+指针）；两日全局条目 fixture 产出稳定画像；真实压缩会话出现结构化 Pre-compact Archive。
- **B3**：实验门评审记录（≥7/10）归档；promote 的 skill 新会话原生可用；中文 fixture BM25 排序优于子串；新增 ~20-28 测试全绿。
- **B4**：CI 双平台绿；干净环境按 README 10 分钟装好；发布门禁 checklist 全勾。

### 6.3 Mock 与 fixture 约定

- LLM 拦截统一走 `tests/helpers/mockllm.ts`（自 integration.test.ts 抽提）：按 prompt 特征分发 提炼/裁决/聚合/归档/handoff/检测 六类 canned 响应；支持注入失败（超时/坏 JSON/空数组）验证降级路径。
- 所有 fs 操作落 `os.tmpdir()` 下临时目录，`OPENCODE_PI_MEMORY_DIR` 环境变量隔离；禁止写真实 `~/.opencode-memory`。
- 中文 fixture 必须覆盖：混合中英文、CJK 检索、"## " 出现在条目内容、同日/跨日证据。

### 6.4 发布门禁 Checklist（B4 末尾逐项打勾）

- [x] `bun test tests/` 全绿（真实 LLM 测试仅因未设置 RUN_LLM 而预期 skip）
- [x] `RUN_LLM=1 bun test tests/integration.test.ts` 本地全绿（10/10，2026-08-06）
- [x] `bun run typecheck` 零错误
- [ ] CI ubuntu + windows 双平台绿
- [x] 隔离配置加载 Release 单文件 → OpenCode 1.18.14 注册全部 13 工具与 9 个 `/mymem*` 命令名、零宿主错误
- [x] frozen-lockfile 干净目录安装 → typecheck / 150 离线测试 / 单文件构建全绿
- [ ] dogfood：B1-B3 全开真实使用 ≥3 天，无静默故障日志堆积
- [x] 密钥/个人路径清扫零命中
- [x] CHANGELOG 0.2.0、双语 README、工作原理图、技术架构图、架构/安全/社区/发布文档与发布交接记录齐全（badge 与 package 仓库 URL 待远端地址）
- [ ] 版本 bump + tag + GitHub Release notes
- [ ] （用户）git 身份 / 仓库名 / 公私 三决策已落实

### 6.5 成本预算

新增 LLM 调用：画像聚合 ≤1 次/日（闸门）；归档 ≤1 次/会话空闲（>12K 才触发）；结构化 handoff ≤1 次/压缩（替代静态）。典型会话仍 3 次调用，最坏 5-6 次，≈$0.02/会话，月百会话 <¥15。README 成本段落同步更新。

---

## 7. 风险登记册

| # | 风险 | 等级 | 缓解 |
|---|---|---|---|
| R1 | Skill 重复检测质量不达标 | 高 | 实验门 go/no-go；不合格暂缓本项不影响发布 |
| R2 | 画像偏好横跳 | 中高 | 证据门槛（≥2 不同日期）+ 20h 节律 + 只 add/update + 单次 ≤5 |
| R3 | 压缩信息丢失 | 中高 | 归档原文可逆 + digest 结构化 + 永不归档规则 + 失败零写入 + 单次 ≤30% |
| R4 | BM25 中文检索质量 | 中 | CJK bigram + 中文 fixture 强制覆盖 + 子串回退 |
| R5 | 写 skills 目录误伤用户文件 | 中 | 注册表白名单 + 三重校验 + 原子写 + demote 可逆 |
| R6 | 跨平台路径/换行问题 | 中 | CI windows matrix + 全部 `path.join` + fixture 覆盖 |
| R7 | LLM 成本爬升 | 低 | 节律闸门 + §6.5 预算监控 |
| R8 | compacting hook 增加压缩延迟 | 低 | handoff max_tokens 1200 / timeout 60s / 失败回退静态 |

---

## 8. 实施纪律（编码期遵守）

1. 每批开工前更新本文件状态栏（TODO → IN_PROGRESS → DONE）。
2. 最小修复原则：新功能不夹带重构；发现一期缺陷单独提交修复。
3. 禁 `as any` / `@ts-ignore` / 空 catch；所有新写入走原子写；所有新 LLM 调用走静默降级。
4. 每项 = 实现 + 测试同批提交；测试先行（fixture 先行）优先。
5. 批次退出标准未过不进下一批；发布门禁未过不打 tag。
