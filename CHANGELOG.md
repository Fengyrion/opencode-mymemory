# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [0.2.0] - 2026-08-07

二期发布：记忆治理 + 检索 + 技能资产 + 发布工程。

### Added

- **全局记忆分区**：自动提炼的 global 条目归入 `## 自动提炼` 节，手动条目保持在手动区
- **分段提炼**：会话 >30K 字符自动切段（10% 重叠防上下文断裂），早期决策不再丢失；超长截尾至 8 段上限
- **冷启动导入**：`memory_import` 一键继承 pi 记忆资产（`~/.pi/agent/memory`）与项目 AGENTS.md；支持 dry-run 预览、幂等标记、force 重导
- **稳定项目身份与迁移**：OpenCode `project.id` 哈希隔离同名项目；`memory_projects migration_plan/migrate_legacy` 提供无静默合并的显式旧目录迁移
- **混合记忆压缩**：
  - 会话内：上下文压缩前 LLM 生成结构化产物归档（`Pre-compact Archive`：Decisions/Artifacts/Open State/Next Steps 四节强制校验），失败回退静态 handoff
  - 长期：显式启用后，项目记忆超过阈值触发归档式压缩——LLM 只能从代码预过滤候选中选择（≤30%，不归档无效日期、近期决策、方法或任何 work_task）→ 原文按月移入 `ARCHIVE.md` → 生成式 digest → 唯一指针条目；archive 支持读取、搜索与 `memory_unarchive` 显式恢复，唯一的完全相同重现候选可自动恢复
- **L3 用户画像**：跨项目偏好慢速聚合（≥20h 节律 + 证据门槛：≥2 个不同日期才写入，防偏好横跳），`PROFILE.md` 注入优先级最高（1.5K，总注入上限 16K 不变）
- **BM25 检索**：`src/bm25.ts` 零依赖纯 TS（CJK bigram + 拉丁分词）；`memory_search` 子串匹配 + BM25 补充召回；裁决输入 >40 条时 BM25 预裁剪 top25
- **Skill 资产提升**：`memory_skill`（scan/propose/promote/demote/restore/list）使用内容哈希 proposal 两阶段确认；验证 work_method 证据、官方名称约束、YAML 转义和全部已知 Skill 根目录冲突
- **Project scope 工具链**：`memory_write/read/search/forget/restore` 支持当前项目；archive 可直接读取和搜索，恢复记录保存 `projectId/projectSlug`
- **codegraph 对接**：`auto-memory.json` 的 `injection.codegraphHint` 开关（默认关）
- **CI**：GitHub Actions 双平台（ubuntu + windows）bun test + typecheck
- **发布供应链**：单文件 `dist/mymemory.js` 构建、版本/tag 一致性门禁、SHA-256、GitHub provenance attestation 与自动 Release notes
- **社区工程**：安全策略、行为准则、支持与治理文档、Issue Forms、PR 模板、Dependabot 与 CodeQL
- **双语文档与图示**：中英文 README 互链并分别提供完整用户说明；新增普通用户“工作原理图”和程序员“技术方案框图”，同时保留 Mermaid 源文件、SVG 与 PNG 发布资产
- **发布文档**：CHANGELOG、CONTRIBUTING、ROADMAP-v2 与 `docs/RELEASE-HANDOFF-v0.2.0.md`，明确区分用户变更、技术决策、发布步骤、验证证据和远端待办
- **配置命令 UX**：插件自动注册 `/mymem`、`/mymem-auto`、`/mymem-status`、`/mymem-compr`、`/mymem-thr`、`/mymem-model`、`/mymem-endpoint`、`/mymem-doctor`、`/mymem-reset`；新增 `memory_config` 工具，配置热加载、跨进程原子更新、凭证脱敏、语义诊断与保留记忆的安全 reset
- **归档可观察性与手动控制**：`/mymem-status` 显示当前项目字符使用率、接近/超过阈值状态、安全候选数、累计归档原文数和最近一次归档；`/mymem-compr now` 可在保持全部安全护栏与可恢复性的前提下立即运行一次归档
- **新手友好说明**：README 新增大白话产品介绍、隐私边界、记忆类型、三种推荐配置、命令使用场景与联网影响；`/mymem` 帮助和命令面板说明同步中文化

### Changed

- 注入快照顺序：`PROFILE → scratchpad → 项目记忆 → 今日日志 → 长期记忆 → 昨日日志`（预算重分配，总上限不变）
- 提炼入口改为分段提炼（≤30K 行为不变）
- `memory_search` 增加 BM25 召回；工具从 8 个增至 13 个
- 自动远程处理改为隐私优先：`extraction.enabled=false`；自动归档同样默认关闭
- `@opencode-ai/plugin` 固定为 1.18.14，TypeScript 5.9.3 成为直接、精确版本的开发依赖

### Fixed

- SDK 合同统一归一化：兼容当前 `{ data, error }` 与旧式裸返回，错误包装不再被当成有效 session/messages
- idle 管线采用持久化内容哈希 cursor、按 session in-flight 去重与 `dispose` flush；成功空提取推进 cursor，传输/解析失败不推进并可重试
- 项目文件使用 Unicode 可读前缀 + `project.id` 哈希，避免同名 basename 与中文目录退化为 `root`
- 所有同文件 read-modify-write 在进程内串行化；统一结构解析器并转义正文中的保留节标题/伪造条目元数据
- 同文件写入与 idle/导入/合并/压缩/画像/Skill 工作流加入跨进程排他锁和崩溃锁回收；导入幂等检查与写入处于同一事务
- stable 快照与 BM25 索引使用文件指纹识别其他进程写入，并避免把构建期间变化的混合代际结果缓存为最新
- 项目合并按条目 id 去重、检测同 id 异内容冲突，支持“已复制但源目录尚未归档”后的安全重试
- Skill promote/demote/restore 在注册表失败时回滚目录状态；无法注册的新 Skill 转移到 recovery，避免未登记内容继续生效
- `memory_search` 每日日志扫描改为可配置有界窗口（默认 90，最大 3650），避免历史文件增长导致无界 I/O
- BM25 改为真正的倒排 posting 索引，查询不再逐文档重新分词；10,000 条合成文档基准中，100 次稀疏查询约 1 ms（机器相关，仅作回归参考）
- 维护型 LLM 输入增加硬预算：归档选择 100 候选/单批最多 30 条、digest 单条 2K、画像 200 条、Skill 检测 100 条；显式工具文本同样限制空白与超大输入
- restore 可接管崩溃遗留 claim 并幂等续做；导入使用来源派生 id，修复“内容已写、幂等标记未写”崩溃窗口
- Skill demote/restore 再校验注册路径必须位于插件管理的官方 Skill 根目录，拒绝结构合法但路径越界的注册表记录
- 画像 update 必须有晚于目标画像条目的全局证据；动作全部被拒时仅记录退避诊断，不推进全局输入水位
- project forget/restore 恢复链保存并校验项目身份与原分节；archive 纳入 read/search
- Skill demote 记录真实改名路径并提供 restore；promote 未经 proposal 确认不落盘，并以排他创建避免竞态覆盖外部 Skill
- Skill 注册表执行严格 schema 校验；可解析但结构损坏的 JSON 不再被当成空表写回

- typecheck 脚本统一为 `tsc --noEmit` 并使用项目 tsconfig
- `resolveSlug` 重构复用 `resolveProjectRoot`
- 发布前独立 review 加固（K3-256K）：
  - 原子写补齐：`appendToArchive` 建节路径 / `memory_forget` / `scratchpad`（clear·done·undo）直写改为 tmp+rename
  - 读错误收窄：`appendToSection`/`appendBeforeSection` 仅容忍 ENOENT（EACCES 等不再按空文件重建，堵数据丢失通道）
  - 归档 digest 判定修正为"当月"口径（此前历史月份 digest 会永久抑制新月 digest 生成）
  - 归档幂等：已归档 id 重跑跳过（压缩中途崩溃恢复不再产生重复块）
  - 裁决 update 目标 id 失效时回退落 new（候选不再静默丢失）
  - `mergeProject`/`memory_import` slug 入参消毒（堵路径穿越）
  - skill 注册表损坏抛错（不再被空表静默覆盖丢失全部记录）；demote rename 失败中止并修正消息路径；list 兼容缺失 promotedAt
  - 画像聚合 LLM 失败不再推进 20h 节律闸门（瞬时故障不再导致画像停更）
  - `pruneForJudge` 补足循环去重；条目 id 改随机 8hex（跨进程防碰撞）；`buildEntryBlock` 剥离伪造条目元数据行
  - `loadCompressionConfig` triggerChars 类型/范围校验
  - 集成测试改为真实跳过（CI skip 计数可见，不再空转 pass 虚增绿灯）；官方运行方式定为单文件（`bun test tests/integration.test.ts`，新增 `bun run test:llm`），杜绝与 snapshot 测试共享进程时的跨文件污染
  - 死代码清理：`sectionForType`/`middleTruncate`/`startTruncate`/`truncateTail`

## [0.1.0] - 2026-08-05

一期：显式记忆工具 + 自动记忆提炼管线（移植 pi-memory / pi-auto-memory）。

- 8 个显式工具：`memory_write` / `memory_read` / `memory_list` / `memory_search` / `memory_forget` / `memory_restore` / `scratchpad` / `memory_status`
- 自动提炼四类工作记忆（`work_fact` / `work_task` / `work_method` / `work_artifact`），priority 评分（<70 丢弃），LLM 裁决去重（new/update/skip）
- 项目记忆四节分 + stable 快照注入（16K 上限，检查点刷新）+ 退出总结 + 压缩 handoff
- 零会话副作用（LLM 走 HTTP 直连）；纯 Markdown 存储；可恢复删除
- 28 项测试基线（25 单元 + 3 集成）
