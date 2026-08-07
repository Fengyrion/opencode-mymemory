/**
 * 集成测试（真实 LLM）：自动提炼管线端到端
 *
 * 需要：网络 + ~/.local/share/opencode/auth.json 中的 opencode-go 凭证
 * 运行：RUN_LLM=1 bun test tests/integration.test.ts（必须单文件跑——本文件在模块顶层覆盖
 *       OPENCODE_PI_MEMORY_DIR，与 snapshot.test.ts 等共享 bun 单进程模块缓存时会相互污染）
 * 说明：默认跳过（CI 无网络/凭证）；会真实调用 LLM（提炼+裁决+总结 ≈ 3 次调用，约 $0.01）。
 *       测试数据写入临时目录（OPENCODE_PI_MEMORY_DIR 覆盖），绝不触碰真实 ~/.opencode-memory。
 */
import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { homedir } from "os";
import { join, resolve } from "path";
import { promises as fs } from "fs";
import { tmpdir } from "os";
import type { PluginInput } from "@opencode-ai/plugin";

type Hooks = Awaited<ReturnType<(typeof import("../src/mymemory"))["default"]>>;

async function idle(hooks: Hooks, sessionID: string): Promise<void> {
  await hooks.event?.({
    event: { type: "session.idle", properties: { sessionID } },
  } as unknown as Parameters<NonNullable<Hooks["event"]>>[0]);
}

function toolContext(sessionID: string) {
  return {
    sessionID,
    messageID: "message-integration",
    agent: "integration",
    directory: join(tmpMem, "proj"),
    worktree: join(tmpMem, "proj"),
    abort: new AbortController().signal,
    metadata(_input: { title?: string; metadata?: Record<string, unknown> }) {},
    async ask(_input: { permission: string; patterns: string[]; always: string[]; metadata: Record<string, unknown> }) {},
  };
}

const runLLM = process.env.RUN_LLM === "1";
// 未设 RUN_LLM 时真实跳过（CI 上 skip 计数可见），而非空转 pass 虚增绿灯
const llmTest = runLLM ? test : test.skip;

// 在模块加载前设置临时记忆目录（MEM_DIR 在 mymemory.ts 模块顶层定型）
const tmpMem = join(tmpdir(), `mymem-integ-${Date.now()}`);
process.env.OPENCODE_PI_MEMORY_DIR = tmpMem;

const t = new Date();
const localToday = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
const conversation = [
  { role: "user", parts: [{ type: "text", text: "我们开始做股票分析工具，先确定整体架构：用 akshare 免费接口拉取 A 股数据，包括日K、周K、分钟线，还有北向资金流向数据。数据层需要统一封装，四个接口：daily_kline、weekly_kline、minute_kline、northbound_flow。注意 akshare 接口名经常变动，要做异常兜底，免费接口有延迟，实盘前必须用收费数据源复核" }] },
  { role: "assistant", parts: [{ type: "text", text: "好的，数据层封装四个接口，统一异常兜底，免费接口延迟问题我会记录在文档里" }] },
  { role: "user", parts: [{ type: "text", text: "技术指标我习惯用 MACD 和均线系统，均线用 20 日和 60 日两条。指标计算要单独放一个模块，不要和数据处理混在一起，这样以后加 RSI、布林带都方便。指标参数要支持配置，不要写死" }] },
  { role: "assistant", parts: [{ type: "text", text: "明白，指标模块独立设计，参数可配置，MACD 和 MA20/MA60 均线优先实现" }] },
  { role: "user", parts: [{ type: "text", text: "分析报告的输出格式很重要：每次个股分析完必须给出明确结论，然后是支撑依据，最后必须有风险提示。结论要直接说买/卖/观望，不能只给一堆数据让用户自己判断。这个格式以后所有个股分析都沿用，不要每次重新商量" }] },
  { role: "assistant", parts: [{ type: "text", text: "好的，报告固定格式：结论→依据→风险提示，每次必须给明确买卖建议，这个规范我记下来了" }] },
  { role: "user", parts: [{ type: "tool", tool: "memory_status" }] },
  { role: "assistant", parts: [{ type: "text", text: "检查完毕" }] },
] as Array<{ role: string; parts: Array<{ type: string; text?: string }> }>;

describe("integration: auto-distillation pipeline (real LLM)", () => {
  let hooks!: Hooks;

  beforeAll(async () => {
    // 防御：bun 单进程共享模块缓存，其他测试文件可能覆盖过 env；每次工厂调用前重设
    process.env.OPENCODE_PI_MEMORY_DIR = tmpMem;
    if (!runLLM) return;
    await fs.mkdir(tmpMem, { recursive: true });
    await fs.writeFile(
      join(tmpMem, "auto-memory.json"),
      JSON.stringify({ extraction: { enabled: true }, compression: { enabled: false } }),
      "utf8",
    );
    // 动态 import：确保 MEM_DIR 读取到已覆盖的 env
    const mod = await import("../src/mymemory");
    hooks = await mod.default({ client: {
      session: {
        messages: async () => ({ data: conversation }),
        get: async () => ({ directory: join(tmpMem, "proj") }),
      },
    } } as unknown as PluginInput);
  });

  afterAll(async () => {
    await fs.rm(tmpMem, { recursive: true, force: true }).catch(() => {});
  });

  llmTest("pipeline writes project memory with sections", async () => {
    await idle(hooks, "ses_integ_test");
    const projFile = join(tmpMem, "projects", "proj", "MEMORY.md");
    const content = await fs.readFile(projFile, "utf8").catch(() => "");
    expect(content.length).toBeGreaterThan(0);
    expect(content).toMatch(/## (决策与约定|项目背景|方法与经验|进度与待办)/);
    expect(content).toMatch(/#work_(fact|task|method|artifact)/);
  }, 60000);

  llmTest("exit summary written to daily log", async () => {
    const daily = await fs.readFile(join(tmpMem, "daily", `${localToday}.md`), "utf8").catch(() => "");
    expect(daily).toContain("## Session Summary");
  });

  llmTest("injection includes project memory section", async () => {
    const out = { system: [] as string[] };
    await hooks["experimental.chat.system.transform"]?.(
      { sessionID: "ses_integ_test", model: {} } as Parameters<NonNullable<Hooks["experimental.chat.system.transform"]>>[0],
      out,
    );
    expect(out.system[0]).toContain("## Project Memory");
  });

  llmTest("global preferences land in ## 自动提炼 section (v2 item 8)", async () => {
    const conv = [
      { role: "user", parts: [{ type: "text", text: "我以后所有项目都用 pnpm 作为包管理器，永远不变，不要用 npm，也不要混用 yarn，这是我在任何项目里都适用的固定偏好" }] },
      { role: "assistant", parts: [{ type: "text", text: "好的，已记录 pnpm 偏好" }] },
      { role: "user", parts: [{ type: "text", text: "我习惯每周五下午做一次完整的代码走查，这也是固定习惯，每个项目都适用，走查时重点看数据流和错误处理" }] },
      { role: "assistant", parts: [{ type: "text", text: "明白，周五走查" }] },
      { role: "user", parts: [{ type: "text", text: "遇到重大架构决策先写设计文档再动手改代码，这是通用工作方法，任何技术栈都遵守这个流程，不要跳过文档阶段" }] },
      { role: "assistant", parts: [{ type: "text", text: "好的，先文档后代码" }] },
      { role: "user", parts: [{ type: "text", text: "我不用 docker 桌面版，坚持用命令行工具，所有环境都一样，配置也要写成可复制的脚本而不是图形界面点选" }] },
      { role: "assistant", parts: [{ type: "text", text: "记下了，命令行 docker" }] },
    ] as Array<{ role: string; parts: Array<{ type: string; text?: string }> }>;
    const mod = await import("../src/mymemory");
    const h = await mod.default({ client: {
      session: {
        messages: async () => ({ data: conv }),
        get: async () => ({ directory: join(tmpMem, "proj") }),
      },
    } } as unknown as PluginInput);
    await idle(h, "ses_integ_global");
    const mem = await fs.readFile(join(tmpMem, "MEMORY.md"), "utf8").catch(() => "");
    expect(mem).toContain("## 自动提炼");
    expect(mem).toMatch(/#work_fact/);
  }, 60000);

  llmTest("segmented extraction keeps early decisions from >30K session (v2 item 4)", async () => {
    const earlyDecision = "早期架构决策：数据层必须用 TypeScript 泛型统一封装所有外部数据接口";
    const filler = "这是一段普通的技术讨论内容，不包含值得长期记忆的关键信息，只是为了把会话撑到超过分段阈值。".repeat(1400); // ~56K
    const conv: Array<{ role: string; parts: Array<{ type: string; text?: string }> }> = [
      { role: "user", parts: [{ type: "text", text: earlyDecision + "。请确认这个方向。" }] },
      { role: "assistant", parts: [{ type: "text", text: "确认，泛型统一封装。" }] },
    ];
    for (let i = 0; i < 60; i++) {
      conv.push({
        role: i % 2 === 0 ? "user" : "assistant",
        parts: [{ type: "text", text: filler.slice(i * 900, i * 900 + 900) }],
      });
    }
    const mod = await import("../src/mymemory");
    const h = await mod.default({ client: {
      session: {
        messages: async () => ({ data: conv }),
        get: async () => ({ directory: join(tmpMem, "proj") }),
      },
    } } as unknown as PluginInput);
    await idle(h, "ses_integ_seg");
    const proj = await fs.readFile(join(tmpMem, "projects", "proj", "MEMORY.md"), "utf8").catch(() => "");
    // 早期决策必须保留；LLM 提炼可能改写语种，用语义匹配（泛型/generics/数据层 任一出现）
    expect(proj).toMatch(/泛型|generics|data layer|外部接口/i);
  }, 120000);

  llmTest("archive pipeline: >trigger project memory archived with digest + pointer (v2 item 3-B)", async () => {
    // 配置：缩小触发阈值（预置数据 ~1K 字符，阈值 500 保证触发）
    await fs.mkdir(join(tmpMem, "projects", "proj"), { recursive: true });
    await fs.writeFile(join(tmpMem, "auto-memory.json"), JSON.stringify({
      extraction: { enabled: true },
      compression: { enabled: true, triggerChars: 500 },
    }), "utf8");
    // 预置项目记忆：6 条明确已被替代的旧事实 + 1 条未完成任务 + 1 条近期决策
    const projFile = join(tmpMem, "projects", "proj", "MEMORY.md");
    const done = (i: number) => `#work_fact OUTDATED SUPERSEDED：模块 ${i} 过去使用 old_api_v${i} 和旧临时目录，这套方案已经被 new_api_v${i} 完全替代，旧信息禁止继续使用，仅有历史审计价值，应从活动记忆移出`;
    let fixture = "## 项目背景\n";
    for (let i = 1; i <= 6; i++) {
      fixture += `<!-- 2026-06-0${i} 10:00:00 [dddd000${i}] -->\n${done(i)}\n\n`;
    }
    fixture += "## 进度与待办\n<!-- 2026-08-01 10:00:00 [oooo0001] -->\n#work_task 未完成任务：新指标模块开发中\n\n";
    fixture += "## 决策与约定\n<!-- 2026-08-01 10:00:01 [cccc0001] -->\n#work_fact 决策：指标模块独立封装\n\n";
    await fs.writeFile(projFile, fixture, "utf8");

    const mod = await import("../src/mymemory");
    const h = await mod.default({ client: {
      session: {
        messages: async () => ({ data: conversation }),
        get: async () => ({ directory: join(tmpMem, "proj") }),
      },
    } } as unknown as PluginInput);
    await idle(h, "ses_integ_archive");

    const archive = await fs.readFile(join(tmpMem, "projects", "proj", "ARCHIVE.md"), "utf8").catch(() => "");
    const active = await fs.readFile(projFile, "utf8").catch(() => "");
    expect(archive.length).toBeGreaterThan(0); // 归档发生（LLM 选择已完成条目）
    expect(archive).toContain("## 2026-06"); // 按月分节
    expect(active).toContain("未完成任务"); // 未完成保留
    expect(active).toContain("已归档至 ARCHIVE.md"); // 指针
  }, 150000);

  llmTest("profile aggregation: cross-day global evidence produces PROFILE.md entry (v2 item 1)", async () => {
    // 预写两条不同日期的全局偏好（模拟历史积累）
    await fs.mkdir(tmpMem, { recursive: true });
    await fs.appendFile(
      join(tmpMem, "MEMORY.md"),
      "<!-- 2026-07-01 10:00:00 [pppp0001] -->\n#work_fact 偏好：所有项目统一使用 pnpm 包管理器，不使用 npm\n\n<!-- 2026-07-05 10:00:00 [pppp0002] -->\n#work_fact 习惯：每周五下午做代码走查\n\n",
      "utf8",
    );
    // 清掉节律 state：保证本次 idle 触发聚合（否则 20h 闸门会跳过）
    await fs.rm(join(tmpMem, ".state.json"), { force: true }).catch(() => {});
    const mod = await import("../src/mymemory");
    const h = await mod.default({ client: {
      session: {
        messages: async () => ({ data: conversation }),
        get: async () => ({ directory: join(tmpMem, "proj") }),
      },
    } } as unknown as PluginInput);
    await idle(h, "ses_integ_profile");

    const profile = await fs.readFile(join(tmpMem, "PROFILE.md"), "utf8").catch(() => "");
    expect(profile.length).toBeGreaterThan(0);
    expect(profile).toMatch(/## (偏好|习惯与工作方式|领域与项目关注)/);
  }, 90000);

  llmTest("compacting produces structured Pre-compact Archive with 4 headings (v2 item 3-A)", async () => {
    const mod = await import("../src/mymemory");
    const h = await mod.default({ client: {
      session: {
        messages: async () => ({ data: conversation }),
        get: async () => ({ directory: join(tmpMem, "proj") }),
      },
    } } as unknown as PluginInput);
    const out = { context: [] as string[] };
    await h["experimental.session.compacting"]?.(
      { sessionID: "ses_integ_handoff" } as Parameters<NonNullable<Hooks["experimental.session.compacting"]>>[0],
      out,
    );
    const daily = await fs.readFile(join(tmpMem, "daily", `${localToday}.md`), "utf8").catch(() => "");
    expect(daily).toContain("## Pre-compact Archive");
    expect(daily).toContain("### Decisions");
    expect(daily).toContain("### Artifacts");
    expect(daily).toContain("### Open State");
    expect(daily).toContain("### Next Steps");
  }, 60000);

  llmTest("memory_skill scan proposes candidates from real work_method entries (v2 item 2)", async () => {
    await fs.mkdir(tmpMem, { recursive: true });
    const methods = [
      "股票数据接口封装前先核对 akshare 版本接口名，接口经常变动，调用要加异常兜底和重试",
      "MACD 参数用 12/26/9 默认值，均线用 20/60 两条，指标参数全部可配置不要写死",
      "个股分析报告固定格式：结论→依据→风险提示，结论必须明确说买/卖/观望，不能只给数据",
      "写代码前先检查项目里是否已有类似工具函数可复用，不重复造轮子",
      "调试时先稳定复现问题再改代码，用二分法逐步定位问题范围，一次只改一处",
      "提交代码前必须跑 bun test 和 typecheck，全绿才允许提交",
    ];
    let seed = "";
    methods.forEach((m, i) => {
      seed += `<!-- 2026-08-01 10:00:0${i} [wmmm00${i}] -->\n#work_method ${m}\n\n`;
    });
    await fs.appendFile(join(tmpMem, "MEMORY.md"), seed, "utf8");

    const mod = await import("../src/mymemory");
    const h = await mod.default({ client: {
      session: {
        messages: async () => ({ data: conversation }),
        get: async () => ({ directory: join(tmpMem, "proj") }),
      },
    } } as unknown as PluginInput);
    const res = await h.tool!.memory_skill.execute({ action: "scan" }, toolContext("ses_integ_skill"));
    expect(typeof res).toBe("string");
    expect(res).toContain("candidate");
    expect(res).not.toContain("failed");
    expect(res).not.toContain("only ");
  }, 90000);

  llmTest("memory_search BM25 fallback recalls relevant CJK entry (v2 item 7')", async () => {
    // 自足种子：3 条中文记忆（一条与查询主题相关但无精确子串重叠）
    await fs.mkdir(tmpMem, { recursive: true });
    const seed = [
      "<!-- 2026-08-01 10:00:00 [bm250001] -->\n#work_fact 个股分析报告固定格式：结论→依据→风险提示，结论必须明确说买/卖/观望\n\n",
      "<!-- 2026-08-01 10:00:01 [bm250002] -->\n#work_fact 数据层统一封装四个行情接口\n\n",
      "<!-- 2026-08-01 10:00:02 [bm250003] -->\n#work_fact 指标模块独立封装参数可配置\n\n",
    ].join("");
    await fs.appendFile(join(tmpMem, "MEMORY.md"), seed, "utf8");
    const mod = await import("../src/mymemory");
    const h = await mod.default({ client: {
      session: {
        messages: async () => ({ data: conversation }),
        get: async () => ({ directory: join(tmpMem, "proj") }),
      },
    } } as unknown as PluginInput);
    // 查询词 "交易信号" 与目标条目无精确子串重叠，但 bigram（"信号"→ 无；"报告" 与"报告格式"共享 bigram "报告"）应召回
    const res = await h.tool!.memory_search.execute({ query: "交易报告格式", maxResults: 5 }, toolContext("ses_integ_bm25"));
    expect(typeof res).toBe("string");
    expect(res).toContain("结论→依据→风险"); // BM25 召回报告格式条目
  }, 30000);
});
