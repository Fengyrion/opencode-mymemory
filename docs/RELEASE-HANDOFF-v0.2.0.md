# v0.2.0 发布交接与独立 Review 修订记录

> 版本：0.2.0  
> 交接日期：2026-08-07  
> 用途：向负责创建 GitHub 仓库、执行远端门禁、打 tag 和发布 Release 的 Agent 说明：从首次独立深度 review 到当前二期候选版本，项目修订了什么、验证到了什么程度、还有哪些事项不能在本地代为完成。

## 1. 文档分工与记录位置

项目原本已有变更记录位置，本次在其基础上补齐“发布交接”这一层：

| 文档 | 记录内容 | 面向对象 |
|---|---|---|
| [`../CHANGELOG.md`](../CHANGELOG.md) | 每个版本对用户可见的新增、变化和修复 | 用户、维护者 |
| [`ROADMAP-v2.md`](ROADMAP-v2.md) | 二期技术决策、批次、验收标准、风险和发布门禁 | 开发与 review Agent |
| [`../RELEASING.md`](../RELEASING.md) | 创建仓库、发布前检查、tag、产物验签等操作步骤 | 发布 Agent |
| 本文档 | 独立 review 后的完整修订账本、验证证据和未完成事项 | 发布 Agent、后续维护者 |

`CHANGELOG.md` 不适合塞入所有内部证据，`ROADMAP-v2.md` 也不应承担逐项发布交接，因此本文档作为 v0.2.0 的一次性、可审计交接快照。

## 2. 交接结论

当前版本已达到“本地发布候选（local release candidate）”状态：严格类型检查、150 项离线测试和单文件构建通过；OpenCode 1.18.14 隔离加载与 10 项真实 LLM 集成测试已有历史通过记录；发布工作流、社区文件、双语说明和架构图已齐备。

当前版本还不能被描述为“GitHub 正式发布完成”，原因不是代码缺陷，而是仓库尚无首个 commit、未配置 remote，也没有最终 GitHub URL。远端 CI、CodeQL、Dependabot、分支保护、私密漏洞报告、tag、provenance attestation 和 GitHub Release 均须在仓库创建后完成。

## 3. 从独立 Review 到当前版本的修订账本

以下条目是本轮交接的事实基线；更细的用户可见说明见 `CHANGELOG.md`。

### 3.1 SDK 合同与自动提炼可靠性

- 兼容 OpenCode SDK 当前 `{ data, error }` 包装与旧式裸对象返回，禁止把错误包装误判成有效 session 或 messages。
- idle 管线改为持久化内容哈希 cursor，并增加按 session 的 in-flight 去重；成功的空提取会推进 cursor，传输或解析失败不会推进，因而可以安全重试。
- 插件 `dispose` 会等待后台提炼任务完成，降低退出时丢失最后一轮记忆的概率。
- 自动远程处理改为隐私优先默认关闭；闲时提炼、退出总结、画像、结构化 handoff 和自动归档统一受开关控制。
- 超长会话按 30K 字符分段并保留重叠上下文，避免仅处理尾段而丢失早期决策。

### 3.2 存储一致性、并发与崩溃恢复

- 同文件 read-modify-write 使用进程内队列、跨进程排他锁和原子替换。
- `appendToArchive` 建节、`memory_forget`、scratchpad clear/done/undo 等遗漏路径补齐 tmp + rename 原子写。
- 读取错误只容忍文件不存在；权限错误等不再被当作空文件重建，关闭潜在数据覆盖通道。
- idle、导入、项目合并、压缩、画像、unarchive 和 Skill 变更都有工作流锁与崩溃恢复。
- stable 快照和 BM25 索引使用文件指纹识别其他进程写入，避免缓存混合代际结果。
- 条目 ID 使用随机 8 位十六进制后缀，降低跨进程碰撞；正文中的伪造元数据和保留节标题会被清理或转义。

### 3.3 项目身份、导入与迁移安全

- 项目身份以 OpenCode `project.id` 为主，目录名仅作可读前缀，隔离同名目录和中文路径退化场景。
- `mergeProject` 与 `memory_import` 的 slug 入参经过消毒，阻断路径穿越。
- 项目合并按条目 ID 去重并检测同 ID 异内容冲突，支持复制完成但源目录尚未归档时的幂等重试。
- 导入使用来源派生 ID，并将幂等检查与写入置于同一事务，关闭“内容已写但标记未写”的崩溃窗口。
- 旧项目目录只提供 plan + 明确确认的迁移，不进行静默合并。

### 3.4 长期记忆归档与可观察性

- 长期归档与当前对话上下文压缩在产品说明中明确区分。
- 自动归档默认关闭；候选由代码先执行安全过滤，LLM 不能绕过近期决策、工作任务、工作方法等保护规则。
- 归档原文按月写入 `ARCHIVE.md`，可读取、搜索并显式恢复；重现内容只有在唯一且完全一致时才允许自动恢复。
- 修正 digest 的“当月”判定，避免历史月份 digest 永久抑制新月份生成。
- 已归档 ID 再次执行时跳过，保证压缩中途崩溃后的幂等恢复。
- `/mymem-status` 显示当前字符数、阈值、使用率、接近/超过状态、安全候选数、累计归档数和最近归档时间。
- `/mymem-compr now` 支持立即手动归档，但仍执行全部安全护栏和可恢复流程。
- `triggerChars` 增加类型和范围校验；维护型 LLM 输入均设置硬预算，防止数据增长导致无界成本。

### 3.5 配置命令与普通用户体验

- 新增九组 `/mymem*` 命令：帮助、自动提炼、状态、自动归档、阈值、模型、API 地址、doctor 和 reset。
- 新增 `memory_config` 工具，支持热加载、跨进程原子更新、凭证脱敏、配置诊断和保留已有记忆的安全 reset。
- README 和命令帮助用非专业语言解释插件解决的问题、记忆类型、隐私边界、联网影响和三种推荐配置。
- 中文与英文 README 相互链接，面向国内用户和国际社区分别提供完整说明。

### 3.6 检索、画像与 Skill 资产

- `memory_search` 使用子串匹配加零依赖 BM25 补充召回；BM25 为 CJK bigram + 拉丁分词的倒排 posting 索引。
- 每日日志搜索窗口有界（默认 90 天，最大 3650 天），避免历史文件增长造成无界 I/O。
- 10,000 条合成文档回归基准中，100 次稀疏查询约 1 ms；该数值只作本机回归参考，不作为跨机器性能承诺。
- L3 用户画像要求跨日期证据并按至少 20 小时节律聚合；LLM 失败或全部动作被拒时不错误推进水位。
- Skill promote 使用内容哈希 proposal 两阶段确认，验证证据、名称、YAML 和多 Skill 根冲突。
- Skill 注册表执行严格 schema 与路径边界校验；损坏注册表不再被空表覆盖；promote/demote/restore 的目录与注册表状态具备回滚闭环。

### 3.7 测试、构建、供应链和社区工程

- 严格类型检查统一为 `tsc --noEmit`，使用项目 `tsconfig.json`。
- 集成测试在未设置 `RUN_LLM` 时真实 skip，不再用空转 pass 虚增绿灯；真实测试入口固定为 `bun run test:llm`。
- 发布产物为单文件 `dist/mymemory.js`；Release 工作流校验 tag 与 package 版本一致，生成 SHA-256，并创建 GitHub artifact attestation。
- CI 覆盖 Ubuntu 与 Windows；CodeQL、Dependabot、Issue Forms、PR 模板、安全策略、行为准则、支持和治理文件已加入仓库。
- Actions 均固定到完整 commit SHA；2026-08-07 联网核验显示这些 SHA 与注释标签一致：checkout v6.0.2、setup-bun v2.2.0、codeql-action v4、actions/attest v4。
- 新增普通用户“工作原理图”和程序员“技术方案框图”；Mermaid 源文件、SVG、PNG 同步保留，Release 附带三张 PNG。
- `CONTRIBUTING.md` 与 `RELEASING.md` 已加入图示变更检查，避免架构变化后图片失真。

## 4. 验证证据

| 检查 | 结果 | 证据性质 |
|---|---|---|
| `npx -y bun@1.3.14 run check` | strict typecheck、150 pass、10 skip、0 fail、构建通过 | 2026-08-07 本轮实跑 |
| 真实 LLM 集成测试 | 10/10 | 2026-08-06 历史实跑；本轮未重复消耗远程凭证 |
| OpenCode 1.18.14 隔离加载 | 13 个工具、9 个 `/mymem*` 命令名、零宿主错误 | 历史实跑记录 |
| 凭证与个人路径扫描 | 未命中常见 token 模式或 `C:\\Users\\DX` | 2026-08-07 本轮实跑 |
| 文件体积检查 | 最大发布图片约 247 KB，源文件与测试文件无异常大文件 | 2026-08-07 本轮实跑 |
| Action 引用核验 | 四个固定 SHA 均可从官方 GitHub 仓库对应标签解析 | 2026-08-07 本轮联网实跑 |
| 双语链接、Markdown、UTF-8、图示渲染 | 通过 | 本轮文档复核与前序视觉复核 |

### 依赖漏洞检查的准确边界

不要在 Release notes 中写“本地依赖漏洞审计为 0”。Bun 1.3.14 的 `bun pm scan` 需要项目额外配置第三方 security scanner，本仓库当前未配置，因而本轮不能形成可复现的本地漏洞结论。

当前已具备的防线是锁定精确直接依赖、提交 `bun.lock`、Dependabot 和 CodeQL 配置。创建 GitHub 仓库后应查看 Dependabot alerts 与 CodeQL 首次结果；如发布策略要求 tag 前必须有独立 SCA 结论，应选定并记录一个可信 scanner，再把命令和结果纳入本清单。

## 5. 发布前仍需完成的事项

以下事项是正式发布的阻断项，不能由当前本地检查替代：

- [ ] 创建首个 Git commit；当前仓库全部文件仍为 untracked。
- [ ] 创建或确认 GitHub 仓库并配置 `origin`；当前没有 remote。
- [ ] 确认最终 owner/repository URL 后，为 `package.json` 添加 `repository`、`homepage`、`bugs`，并为 README 添加真实 CI badge。
- [ ] 启用 Issues、private vulnerability reporting；配置 `main` 分支保护和必要检查。
- [ ] 推送 `main`，确认 Ubuntu CI、Windows CI 和 CodeQL 全绿，并检查 Dependabot alerts。
- [ ] 确认 B1-B3 全开 dogfood 至少 3 天且没有静默故障日志堆积；若尚未满足，不应打稳定版 tag。
- [ ] 在干净 checkout 按 `RELEASING.md` 再跑 frozen install 与 `bun run check`。
- [ ] 创建并推送 annotated tag `v0.2.0`，等待 Release workflow 完成。
- [ ] 下载 Release 产物，验证 SHA-256 与 attestation，并在全新 OpenCode 会话做最终 smoke test。

## 6. 给发布 Agent 的推荐顺序

1. 先阅读本文、`CHANGELOG.md` 和 `RELEASING.md`，不要把“本地候选完成”误写成“远端门禁完成”。
2. 确认仓库 owner/name、公开状态和 Git author 身份，再创建首个 commit 与 GitHub remote。
3. 用最终 URL 补齐 package metadata 和 CI badge；这是 URL 确定后的正常发布改动，不要写占位 owner。
4. 推送 `main`，完成仓库设置，并等待所有远端检查。
5. 检查 dogfood 证据和 Dependabot/CodeQL；出现告警时先分级处理，不要直接打 tag。
6. 在干净 checkout 执行 `RELEASING.md` 的完整门禁；只有行为代码发生新变化时才必须重跑真实 LLM 测试。
7. 打 `v0.2.0` annotated tag，验证自动 Release 的插件、校验和、attestation 与三张说明图。

## 7. 可追溯性限制

当前 Git 仓库尚无任何 commit，因此无法通过 `git diff <旧提交>..<当前提交>` 机械重建“首次 review 前后”的逐行变化。本文根据当前代码、测试、`CHANGELOG.md`、`ROADMAP-v2.md` 和前序 review 验证记录整理，是发布前的权威交接快照。首个 commit 建立后，后续版本应继续让每项变更同时落入 commit/PR、CHANGELOG 和对应发布交接记录，以获得完整的机器可追溯历史。

## 8. 发布规范参考

- [GitHub：创建默认社区健康文件](https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/creating-a-default-community-health-file)
- [GitHub：管理仓库的 Actions 设置](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository)
- [GitHub：使用 artifact attestations 建立构建来源证明](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)
