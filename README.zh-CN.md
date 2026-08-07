# opencode-mymemory

[English](README.md) | **简体中文**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![CI](https://github.com/Fengyrion/opencode-mymemory/actions/workflows/ci.yml/badge.svg)](https://github.com/Fengyrion/opencode-mymemory/actions/workflows/ci.yml)

**OpenCode 持久记忆扩展**：显式记忆工具 + 可选的自动记忆提炼管线，纯 Markdown 存储，零会话副作用。自动远程处理默认关闭，需显式 opt-in。

## 先说人话：这个插件是干什么的？

你可能遇到过这种情况：昨天和 OpenCode 讨论了半天，已经确定技术方案、项目限制和下一步任务；今天新开一个会话，它又像第一次见到这个项目，你不得不重新解释一遍。

`opencode-mymemory` 就是给 OpenCode 准备的一本**长期工作笔记**。它帮助 Agent 跨会话记住真正值得保留的内容，例如：

- “这个项目统一使用 pnpm，不要改成 npm。”
- “旧认证模块仍被移动端使用，暂时不能重构。”
- “这个报错是时区转换造成的，上次已经排查过。”
- “订单模块还差退款测试，下次从这里继续。”
- “我喜欢先给结论，再解释原因。”

这些内容会保存为你电脑上的 Markdown 文件。以后再打开项目，插件会把与当前工作有关的记忆交给 Agent，减少重复说明、重复踩坑和新会话断片。

### 它实际做了什么？

1. **记下来**：你说“请记住……”，Agent 可以把内容写入本地长期记忆。
2. **自动整理（可选）**：开启自动提炼后，会话空闲时插件让模型从对话中挑出重要决定、事实、经验和未完成任务；普通闲聊不会全部保存。
3. **下次带回来**：新会话开始时，插件会在固定预算内自动带入个人偏好、当前项目记忆、待办和最近日志。
4. **记忆太多时整理旧资料（可选）**：项目记忆超过阈值后，把适合退出“常用区”的旧内容移入 `ARCHIVE.md`，原文仍可搜索和恢复。

可以把它想成：

> 活动记忆 `MEMORY.md` 是办公桌，归档 `ARCHIVE.md` 是文件柜，插件负责把常用资料放在桌上，把旧资料收进柜子，并在需要时找回来。

## 工作原理图

![opencode-mymemory 面向普通用户的工作原理图](docs/assets/how-it-works.zh-CN.svg)

实线路径都在用户电脑上完成；红色方框与虚线路径是唯一可能联网的步骤，并且只有用户明确开启后才会运行。[发布用 PNG](docs/assets/how-it-works.zh-CN.png) · [Mermaid 源码](docs/diagrams/how-it-works.zh-CN.mmd) · [专业技术架构](docs/ARCHITECTURE.md)

### 它不会做什么？

- 默认不会把你的对话发给外部模型；自动远程处理初始状态是关闭的。
- 不会保存每一句聊天，也不会把完整聊天记录永久塞进提示词。
- 不会训练或修改模型本身；记忆保存在本地文件中。
- 不会让模型的上下文窗口变成无限大。
- “长期记忆归档”不等于 OpenCode 对当前长对话进行的“上下文压缩”。
- 它不能替代 Git、正式文档或任务管理系统；它保存的是帮助 Agent 延续工作的关键信息。

### 普通用户需要理解的四类内容

| 内容 | 大白话解释 | 典型例子 |
|---|---|---|
| 全局记忆 | 不管打开哪个项目都适用的个人习惯 | 回复语言、包管理器偏好、工作方式 |
| 项目记忆 | 只属于当前项目的事实和决定 | 架构约束、重要接口、踩坑经验、当前进度 |
| 每日日志 | 今天发生过什么，方便短期续接 | 会话总结、压缩前交接信息 |
| Scratchpad | Agent 的跨会话待办清单 | 未完成任务、下一步检查项 |

### 新手最简单的用法

安装并重启 OpenCode 后，先运行：

```text
/mymem
/mymem-doctor
```

即使不开自动提炼，你也可以直接对 Agent 说：

```text
请记住：这个项目只使用 pnpm，并且必须兼容 Node.js 20。
```

这属于本地手工记忆，不需要开启自动处理。如果希望插件在日常对话结束后自己挑选重要内容，再运行：

```text
/mymem-auto on
```

注意：开启后，符合条件的会话内容会发送到状态页显示的模型端点。建议先用 `/mymem-status` 确认模型、端点和凭证来源。

设计来源：
- **显式记忆层**（工具/注入/快照/恢复）——移植自 [pi-memory](https://github.com/jayzeng/pi-memory)（pi 生态最流行的记忆扩展）
- **自动提炼层**（四类工作记忆 + priority 闸门 + 裁决去重）——移植自作者自建的 pi-auto-memory 扩展（设计借鉴 [TencentDB-Agent-Memory](https://github.com/Tencent/TencentDB-Agent-Memory) 的 L1 提炼管线）

## 特性

- **13 个工具**：`memory_write` / `memory_read` / `memory_list` / `memory_search` / `memory_forget` / `memory_restore` / `memory_unarchive` / `scratchpad` / `memory_status` / `memory_config` / `memory_import` / `memory_projects` / `memory_skill`
- **内置 Slash 配置命令**：插件自动注册 `/mymem*` 命令，开关、模型、端点、压缩阈值、诊断和安全重置无需手工编辑 JSON
- **自动记忆提炼**（显式启用后在会话空闲时运行）：把对话提炼为四类工作记忆（`work_fact` / `work_task` / `work_method` / `work_artifact`），priority 评分（<70 丢弃），LLM 裁决去重（`new` / `update` 原位替换 / `skip`）
- **稳定项目身份**：使用 OpenCode `project.id` 的短哈希隔离同名项目，目录名保留可读前缀；项目记忆四节分并随上下文注入
- **全局记忆分区**：自动提炼的 global 条目归入 `## 自动提炼` 节，手动条目保持在手动区（v2）
- **分段提炼**：会话 >30K 字符自动切段（10% 重叠防断裂），早期决策不再丢失（v2）
- **冷启动导入**：`memory_import` 一键继承 pi 记忆资产与项目 AGENTS.md（幂等、dry-run）（v2）
- **记忆压缩与恢复**：显式启用后，上下文压缩前结构化产物落盘；项目记忆膨胀时归档式压缩（原文保留 + 生成式 digest + 指针）。`ARCHIVE.md` 可读、可搜索；`memory_unarchive` 可显式恢复，只有唯一且规范化后完全相同的重现候选才会自动恢复（v2）
- **L3 用户画像**：跨项目偏好慢速聚合（证据门槛防横跳），注入优先级最高（v2）
- **BM25 检索**：`memory_search` 子串匹配 + BM25 补充召回（CJK bigram，零外部依赖）（v2）
- **Skill 资产提升**：`memory_skill` 两阶段确认后把有证据的 work_method 提升为原生 OpenCode Skill；检查全部已知 Skill 根目录冲突，支持 demote/restore（v2）
- **退出总结**：会话空闲时 LLM 自动生成 `Session Summary`（Decisions / Lessons Learned / Notes / Follow-ups）写入每日日志
- **stable 快照注入**：PROFILE + scratchpad + 项目记忆 + 今日日志 + 长期记忆 + 昨日日志，总上限 16K，KV 缓存友好（检查点刷新）
- **零会话副作用**：不创建/不删除任何 opencode 会话（LLM 调用走 HTTP 直连），桌面 GUI 无弹窗
- **纯 Markdown 存储**：`~/.opencode-memory/`，可读、可改、可 git
- **可恢复删除**：`memory_forget` 支持全局、项目、日志与 scratchpad，备份到 `recovery/`；`memory_restore` 按原 scope 还原
- **多进程安全**：同一记忆目录上的 read-modify-write、idle、导入、合并、压缩、画像和 Skill 变更均有跨进程锁；崩溃遗留锁可按 PID/时效安全回收

## 安装

### 推荐：安装 Release 单文件

从 GitHub Releases 下载 `mymemory.js` 与 `mymemory.js.sha256`，核对 SHA-256 后，只把 `mymemory.js` 放入 OpenCode 官方插件目录。不要把 `store.ts`、`distiller.ts` 或 `bm25.ts` 单独放进插件目录；它们是内部模块，不是插件入口。

```bash
# macOS / Linux
sha256sum -c mymemory.js.sha256
mkdir -p ~/.config/opencode/plugins
cp mymemory.js ~/.config/opencode/plugins/mymemory.js
```

```powershell
# Windows PowerShell
$expected = (Get-Content .\mymemory.js.sha256).Split(' ')[0].ToUpperInvariant()
$actual = (Get-FileHash .\mymemory.js -Algorithm SHA256).Hash
if ($actual -ne $expected) { throw "SHA-256 mismatch" }
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.config\opencode\plugins"
Copy-Item .\mymemory.js -Destination "$env:USERPROFILE\.config\opencode\plugins\mymemory.js"
```

OpenCode 会按[官方插件目录约定](https://opencode.ai/docs/plugins/)自动加载 `~/.config/opencode/plugins/` 下的插件，无需修改 `opencode.json`。项目级安装可改放到 `<项目>/.opencode/plugins/mymemory.js`。

### 从源码构建

```bash
bun install --frozen-lockfile
bun run check
# 然后复制 dist/mymemory.js 到上述 plugins/ 目录
```

重启 OpenCode。首次注入会自动创建 `~/.opencode-memory/`；输入 `/mymem` 可确认命令与插件已加载。

> 从早期源码安装方式升级：先从 `opencode.json` 中删除旧的 `./plugin/mymemory.ts` 注册，并移走旧目录中的 `mymemory.ts`、`store.ts`、`distiller.ts`、`bm25.ts`，再安装单文件版本，以免同一插件被重复加载。不要删除你的 `~/.opencode-memory/` 数据目录。

## 快速上手

```
你: 记住：我用 pnpm 不用 npm
AI: [调用 memory_write] Saved to long-term memory (MEMORY.md).

# 新会话
你: 我偏好什么包管理器？
AI: pnpm。（直接回答，记忆已注入）

# 自动提炼：执行 /mymem-auto on，正常干活后由会话 idle 沉淀
你: 我们决定数据层封装 daily_kline/weekly_kline/minute_kline/northbound_flow 四个接口...
# 会话空闲 → projects/<slug>/MEMORY.md 自动出现：
#   ## 决策与约定
#   <!-- 2026-08-06 00:28:39 [d2c16da1] -->
#   #work_fact 股票分析工具数据层统一封装 akshare 接口...
```

## 数据布局

```
~/.opencode-memory/
  MEMORY.md                  # 长期记忆（手动区 + ## 自动提炼 分区）
  SCRATCHPAD.md              # 待办清单
  PROFILE.md                 # L3 用户画像（三节：偏好 / 习惯与工作方式 / 领域与项目关注）
  .state.json                # 插件状态（session cursor + 画像节律/拒绝诊断 + 各项目最近归档）
  daily/YYYY-MM-DD.md        # 每日日志（含自动 Session Summary / HANDOFF / Pre-compact Archive）
  projects/<name>-<id-hash>/MEMORY.md  # 项目记忆（四节分）
  projects/<name>-<id-hash>/ARCHIVE.md # 压缩归档（原文按月分节 + digest，可读/搜索）
  recovery/<uuid>.json       # memory_forget 备份（可恢复）
  recovery/orphan-merge-*/   # 项目合并后的源目录归档
  recovery/unregistered-skill-*/ # Skill 注册失败时保留的生成内容
  skills-registry.json       # memory_skill 提升记录
  auto-memory.json           # [可选] 配置覆盖（凭证/压缩/注入）
```

## 自动提炼管线

> 该自动管线默认不运行。只有 `extraction.enabled=true` 时，idle 提炼、退出总结、画像聚合、结构化 handoff 和自动归档压缩才允许发起远程 LLM 请求；`/mymem-compr now` 等用户明确触发的远程操作不依赖自动开关。

```
会话空闲 (session.idle)
  └─ 噪音闸门：用户消息 <3 条 或 用户文本 <200 字符 → 跳过
  └─ 提炼调用①（deepseek-v4-flash, thinking off, JSON）
      四类 + priority(<70 丢弃) + scope(project/global) → 0~5 条候选（>30K 自动分段）
  └─ 裁决调用②（一次合批；条目 >40 时 BM25 预裁剪）
      候选 + 现有条目 → 每条 new / update(原位替换) / skip
  └─ 写入：project → projects/<slug>/MEMORY.md 分节；global → MEMORY.md ## 自动提炼
  └─ 记忆压缩（项目记忆 > 阈值）：归档选择 → 原文归档 ARCHIVE.md → digest → 指针
  └─ 画像聚合（≥20h 节律 + 新全局条目）：跨日证据 → PROFILE.md
```

启用后的成本：每会话**典型 3-6 次 LLM 调用**（提炼 + 裁决 + 压缩 + 画像 + 退出总结），含重试上限，≈ $0.01-0.02/会话。默认关闭时自动 LLM 调用为 0。

## 配置

推荐直接使用插件自动注册的 OpenCode 命令，无需自己创建 JSON 或 command 文件。多数用户只需要 `/mymem`、`/mymem-doctor`、`/mymem-auto` 和 `/mymem-status`；其余是长期重度使用时的维护选项。

| 命令 | 用大白话说，它做什么 | 什么时候用 | 是否会把内容发给模型 |
|---|---|---|---|
| `/mymem` | 打开说明书，同时看看插件现在是否正常 | 第一次安装、不知道下一步做什么时 | 否 |
| `/mymem-doctor` | 做一次体检：检查目录能否写入、配置是否合法、有没有可用凭证 | 安装后、命令不工作或自动提炼没有运行时 | 否，不测试远程连接 |
| `/mymem-status` | 查看仪表盘：自动功能是否生效、使用哪个模型、记忆放在哪里、项目记忆离归档阈值还有多远 | 想确认当前状态或排查“为什么没自动运行”时 | 否；密钥也不会显示 |
| `/mymem-auto on` | 允许插件在会话空闲时自动挑选并整理重要记忆 | 不想每次都亲口说“请记住”时 | **会**；之后符合条件的会话内容会发往配置端点 |
| `/mymem-auto off` | 停止自动读取会话并调用模型；已经保存的记忆不会删除 | 暂时不想联网、控制成本或处理敏感项目时 | 关闭后不会自动发送 |
| `/mymem-compr on` | 允许项目记忆太长时自动把旧资料收入 `ARCHIVE.md` | 长期项目、项目记忆持续增长时 | 会，但只有自动提炼已启用且凭证可用时才运行 |
| `/mymem-compr off` | 停止自动归档；不会删除已有活动记忆或归档 | 希望自己决定何时整理时 | 该命令本身不会；若自动提炼仍开启，提炼任务仍会联网 |
| `/mymem-compr now` | 现在就整理一次当前项目，不必等到超过阈值 | 状态页显示记忆臃肿，或者你刚完成一个大阶段时 | **会立即发送**安全过滤后的候选，并生成归档摘要 |
| `/mymem-thr 20000` | 把“项目活动记忆多长以后开始自动整理”设为约 20,000 字符 | 默认 12,000 太频繁或太晚时；一般建议 12,000–20,000 | 否，只修改本地设置 |
| `/mymem-model deepseek-v4-flash` | 指定由哪个兼容模型负责提炼、判断和生成摘要 | 你知道服务端支持哪些模型，并希望更换模型时 | 设置时不会；后续远程任务会使用它 |
| `/mymem-endpoint https://...` | 指定把自动提炼请求发送到哪个兼容 API 地址 | 使用自定义服务、代理或本地兼容接口时 | 设置时不会；后续远程任务会访问它 |
| `/mymem-reset` | 把开关、模型等恢复为安全默认值 | 配置混乱，想重新开始时 | 否；**不会删除已有记忆** |

### 三种常见配置方式

**1. 最重视隐私：只在你明确要求时记忆**

什么都不用开启，保持默认设置。平时直接说“请记住……”。记忆写入、读取、搜索和注入都在本地完成。

**2. 普通推荐：自动帮你整理重要内容**

```text
/mymem-doctor
/mymem-auto on
/mymem-status
```

适合每天频繁使用 OpenCode、经常跨会话继续同一个项目的人。

**3. 长期大型项目：再开启自动归档**

```text
/mymem-auto on
/mymem-compr on
/mymem-thr 20000
/mymem-status
```

归档不是删除：原文进入 `ARCHIVE.md`，仍然可搜索；需要找回时，可以让 Agent 使用 `memory_unarchive` 恢复。

### `/mymem-status` 里几个容易看不懂的词

- `Automatic distillation`：自动提炼。表示插件会不会在会话空闲时让模型挑选值得长期保存的内容。
- `Automatic compression`：自动归档。表示项目活动记忆过长后，会不会整理旧内容。
- `Project archive usage`：当前项目活动记忆的字符数、触发阈值和占用比例；它不是模型 token 使用率。
- `NEARING TRIGGER`：已经达到阈值的 80%，快要触发自动归档。
- `TRIGGER DUE`：已经超过阈值，下一次符合条件的空闲处理可以尝试归档。
- `Eligible archive candidates`：代码规则认为“可以交给模型判断是否归档”的条目数，不表示这些内容一定会被归档。
- `Archived original entries`：当前 `ARCHIVE.md` 中保留的原始记忆数量，不包括生成的摘要。
- `Credentials`：插件是否找到可用模型凭证；只显示来源，永远不显示真实密钥。

命令调用受 schema 约束的 `memory_config` 工具，并以“进程内队列 + 跨进程锁 + 原子替换”更新 `~/.opencode-memory/auto-memory.json`。设置会在下一次 hook/idle 热生效，通常无需重启。若用户已经定义同名命令，插件不会覆盖。[OpenCode 自定义命令](https://opencode.ai/docs/commands/)本质是 prompt 模板，因此每次 slash 配置会使用当前 Agent 完成一次受约束的工具调用。

安全说明：不支持通过 slash 命令传入 API Key，避免密钥进入聊天上下文或命令历史。优先使用 OpenCode 已保存的 `opencode-go` 凭证；高级自定义凭证仍可在受保护的配置文件中设置。endpoint 禁止 URL 内嵌用户名/密码、query 或 fragment。

这里的“归档压缩”只维护当前项目的长期记忆文件：安全候选的原文从活动 `MEMORY.md` 移入可搜索、可恢复的 `ARCHIVE.md`，并保留摘要与指针。它**不是** OpenCode 当前对话的上下文压缩，不会改变模型上下文窗口，也不会把文件强制压到阈值以内。自动模式仅在活动文件字符数**超过** `triggerChars` 后尝试归档；达到 80% 时 `/mymem-status` 会显示 `NEARING TRIGGER`。`/mymem-compr now` 是明确的用户发起远程操作，会把经过代码安全过滤的候选发送到已配置端点进行选择和 digest 生成。

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `OPENCODE_PI_MEMORY_DIR` | `~/.opencode-memory` | 记忆存储目录 |
| `OPENCODE_PI_MEMORY_SNAPSHOT` | `stable` | `stable`=检查点快照（推荐）；`per-turn`=每轮重建 |

`auto-memory.json` 是 slash 命令背后的透明持久化文件；高级用户也可手工覆盖提炼凭证与二期配置：

```json
{
  "extraction": {
    "enabled": false,
    "baseUrl": "https://opencode.ai/zen/go/v1",
    "apiKey": "YOUR_API_KEY_HERE",
    "model": "deepseek-v4-flash"
  },
  "compression": {
    "enabled": false,
    "triggerChars": 12000
  },
  "injection": {
    "codegraphHint": false
  }
}
```

`extraction.enabled` 与 `compression.enabled` 均默认 `false`。启用自动远程处理后，凭证优先使用上述配置；否则读取 `~/.local/share/opencode/auth.json` 中 `opencode-go` 的 key。手工记忆写入、读取、搜索、快照注入和恢复始终是本地操作；`memory_skill scan/propose` 与 `/mymem-compr now` 是用户主动触发的远程调用，会在工具说明中明确提示。

旧版 basename-only 项目目录不会被静默迁移。先调用 `memory_projects action=migration_plan` 查看计划，再调用 `memory_projects action=migrate_legacy confirm=true` 执行无合并的显式重命名；若新旧目录同时存在，工具会拒绝并要求人工处理。

文件更新采用“同进程队列 + 跨进程排他锁 + 临时文件原子替换”。快照和 BM25 索引以文件指纹失效，能识别其他 OpenCode 进程的写入。`memory_search` 默认只扫描最新 90 个每日日志文件，可用 `dailyDays` 在 0–3650 之间显式调整，避免历史日志无限增长后每次检索都做无界 I/O。

## 隐私与安全边界

- 默认配置不发起自动 LLM 请求；`/mymem-auto on`（或等价 JSON）必须显式开启。压缩开关可提前配置，但只有自动提炼与凭证均处于活动状态时才会执行。
- 手工写入、读取、检索、注入、forget/restore/unarchive 都在本地文件系统完成。
- 启用远程处理后，相关会话文本会发送到你配置的兼容 OpenAI API 端点；非本机端点必须使用 HTTPS。
- `memory_skill scan/propose` 与 `/mymem-compr now` 是用户主动触发的远程调用；后者只发送代码预过滤后的当前项目记忆候选。`promote` 需要内容哈希二次确认，且不会覆盖外来 Skill 目录。
- 记忆文件可能包含敏感上下文。不要把 `~/.opencode-memory/` 提交到公共仓库；备份与同步时应按敏感数据处理。

## 架构

```
src/
  mymemory.ts    # 插件入口：hooks（命令注册/注入/压缩/idle 管线）+ 13 个工具
  store.ts       # 存储层：slug/条目/分节/原子写、导入、合并归档、画像、Skill 注册表
  distiller.ts   # 提炼管线：提炼/裁决/压缩/画像/handoff/Skill 检测 prompt、健壮 JSON 解析、LLM 调用
  bm25.ts        # BM25 检索（CJK bigram + 拉丁分词，零依赖）
```

并发、一致性、失败恢复和性能预算的完整设计见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

## 测试

```bash
bun run check                          # typecheck + 全部离线测试 + 单文件构建
RUN_LLM=1 bun test tests/integration.test.ts  # + 集成测试（10 项，真实 LLM，需网络与凭证；必须单文件跑——与单测同进程会相互污染）
```

发布候选验证：150 项离线测试通过、10 项真实 LLM 测试通过、strict typecheck 通过、frozen-lockfile 干净安装通过。覆盖 SDK `{data,error}` 合同、idle 持久 cursor/失败重试/跨进程去重、跨进程原子写与导入、配置并发原子更新/损坏保护/凭证脱敏/热加载、统一结构解析、稳定项目身份与显式迁移、可重试项目合并、project scope 分节恢复、archive 读取/搜索/unarchive、压缩硬护栏、画像新证据门槛、Skill 名称/frontmatter/注册表事务、跨进程缓存失效与有界检索。真实 OpenCode 1.18.14 已在隔离配置中加载 594,862-byte Release 单文件，注册全部 13 个工具与 9 个 `/mymem*` 命令名，宿主错误为 0。

## 与 pi-memory / pi-auto-memory 的关系

| 能力 | pi-memory | pi-auto-memory | opencode-mymemory |
|---|---|---|---|
| 显式记忆工具 | ✅ | — | ✅（移植） |
| stable 快照注入 | ✅ | — | ✅（移植） |
| 自动提炼（四类+priority） | — | ✅ | ✅（移植） |
| 裁决去重（new/update/skip） | — | ✅ | ✅（移植） |
| 退出总结 | ✅ | — | ✅（移植） |
| 项目记忆 | — | ✅ | ✅（移植） |

## TODO（待开发开口项 / 三期）

- **qmd 向量语义检索**（三期）：当记忆持续膨胀（BM25 不够用，`memory_status` 提示 MEMORY.md > 50KB 时）再启，复用 pi-memory 的 Windows shim 经验
- **多设备记忆同步 / Web 管理界面**（远期）

三期不会仓促推进。当前版本已经是一套完整的 local-first 记忆系统；语义检索是面向显著增大的记忆库所准备的后续召回增强能力。

## 致谢 / Credits

本项目取长补短，设计思想借鉴并融合了以下优秀开源项目（**均为 MIT 许可**），特此感谢：

| 项目 | 许可证 | 借鉴部分 |
|---|---|---|
| [pi-memory](https://github.com/jayzeng/pi-memory) · jayzeng | MIT | 显式记忆层：工具 / stable 快照注入 / 退出总结 / 可恢复删除 |
| [TencentDB-Agent-Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory) · Tencent | MIT | L1 自动提炼管线：四类工作记忆 / priority 闸门 / 裁决去重 |

本实现为**纯重写适配**（非代码复制）：取 pi-memory 的显式记忆与稳定注入，取 TencentDB-Agent-Memory 的自动提炼与去重裁决，面向 opencode 插件体系重新设计实现。

如果这两个上游项目对你有帮助，欢迎前往 [pi-memory](https://github.com/jayzeng/pi-memory) 与 [TencentDB-Agent-Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory) star 支持。

## 版本

- **v0.2.0**（2026-08-07）：二期 10 项 + 配置命令 UX——全局记忆分区、分段提炼、冷启动导入、孤儿项目清理、混合记忆压缩、L3 用户画像、codegraph 开关、Skill 资产提升、BM25 检索、`/mymem*` 配置命令、发布工程
- **v0.1.0**：一期——显式记忆工具 + 自动提炼管线（28 测试基线）

## License

MIT

贡献、安全报告、支持和发布流程分别见 [`CONTRIBUTING.md`](CONTRIBUTING.md)、[`SECURITY.md`](SECURITY.md)、[`SUPPORT.md`](SUPPORT.md) 与 [`RELEASING.md`](RELEASING.md)。
