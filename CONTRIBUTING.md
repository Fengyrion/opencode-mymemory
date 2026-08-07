# Contributing to opencode-mymemory

感谢你愿意参与贡献。本项目是一个 OpenCode 记忆插件，优先保持**小而稳**：纯 Markdown 存储、零会话副作用、全链路静默降级。

## 开发环境

- [Bun](https://bun.sh) ≥ 1.3.14（构建 / 测试 / 包管理）
- OpenCode ≥ 1.18.14（宿主兼容基线）
- TypeScript 严格模式（`bun run typecheck`）

```bash
bun install
bun run check          # strict typecheck + 离线测试 + Release 单文件构建
RUN_LLM=1 bun test tests/integration.test.ts   # + 真实 LLM 集成（需网络与 opencode-go 凭证；单文件跑，避免跨文件污染）
```

## 代码约定

- **生产源码禁用** `as any`、`@ts-ignore`、`@ts-expect-error`；确有必要的宽类型转换用 `as unknown as T`
- **禁止无说明吞错**：仅允许对明确可忽略的 `ENOENT`、清理失败等情况使用空 catch，并在同一行说明原因
- **事务写入**：read-modify-write 必须走同进程队列、跨进程锁与「临时文件 + rename」；跨文件状态变更必须有回滚或可重试设计
- **静默降级**：一切 LLM 调用 / 文件操作失败只能记日志或返回错误消息，绝不阻塞会话主流程
- **纯函数优先**：可单测的逻辑放 `store.ts` / `distiller.ts` / `bm25.ts`，`mymemory.ts` 只做编排
- **测试先行**：新功能必须有配套单元测试（fixture 走 `os.tmpdir()`，禁写真实 `~/.opencode-memory`）
- **图文同步**：若改动影响数据流、网络边界、持久化、hooks、工具、命令或并发模型，必须评估并更新 `docs/diagrams/*.mmd`，再按 `docs/diagrams/README.md` 重新生成发布图片；不要手工修改 `docs/assets/` 中的生成文件
- 行宽与现有文件一致；注释中文为主，接口描述中英双语

## 提交规范

- 信息格式：`type: summary`（type ∈ `feat|fix|docs|chore|test|refactor`）
- 实现与测试同批提交；每批功能保持可独立发布的完整性

## 版本发布

版本号遵循 SemVer；变更记录写入 `CHANGELOG.md`（Keep a Changelog 格式）；发布前跑发布门禁：

```text
bun run check             typecheck、离线测试、构建全绿
RUN_LLM=1 bun test tests/integration.test.ts 全绿（涉及 LLM 管线的发布）
Release 单文件在隔离 OpenCode 配置中成功加载全部工具
CI 双平台（ubuntu + windows）绿
```

发布由 `v<package.json version>` 标签触发。工作流会重新验证源码、生成 `mymemory.js` 与 SHA-256、创建 provenance attestation，并发布 GitHub Release；标签与包版本不一致时会失败。

## 仓库结构

```
src/
  mymemory.ts   # 插件入口：slash 命令注册 + hooks + 13 个工具
  store.ts      # 存储层：条目/分节/原子写/导入/合并/画像/Skill 注册表
  distiller.ts  # LLM 管线：prompt / 健壮 JSON / 压缩 / 画像 / handoff / Skill 检测
  bm25.ts       # BM25 检索（CJK bigram，零依赖）
tests/          # 单元 + 集成（RUN_LLM=1）
docs/           # 设计文档（ROADMAP-v2）
  diagrams/     # Mermaid 架构图唯一事实来源
  assets/       # 自动生成的 GitHub/Release SVG 与 PNG
```

提交问题、行为规范和安全报告方式分别见 `.github/ISSUE_TEMPLATE/`、`CODE_OF_CONDUCT.md` 与 `SECURITY.md`。
架构不变量见 `docs/ARCHITECTURE.md`，维护者发布流程见 `RELEASING.md`。
