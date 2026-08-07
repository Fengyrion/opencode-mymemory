# opencode-mymemory

**English** | [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![CI](https://github.com/Fengyrion/opencode-mymemory/actions/workflows/ci.yml/badge.svg)](https://github.com/Fengyrion/opencode-mymemory/actions/workflows/ci.yml)

**Persistent memory for OpenCode**: explicit memory tools plus an optional automatic memory-distillation pipeline, stored as plain Markdown with no session side effects. Automatic remote processing is disabled by default and requires an explicit opt-in.

## In plain language: what does this plugin do?

You may have seen this happen: yesterday you spent hours discussing a project with OpenCode and settled its technical direction, constraints, and next tasks. Today you start a new session, and the agent acts as if it has never seen the project before. You have to explain everything again.

`opencode-mymemory` gives OpenCode a **long-term work notebook**. It helps the agent remember information that is genuinely useful across sessions, for example:

- “This project uses pnpm. Do not switch it to npm.”
- “The legacy authentication module is still used by the mobile app and cannot be refactored yet.”
- “This error was caused by timezone conversion; we already investigated it.”
- “The order module still needs refund tests. Continue there next time.”
- “I prefer the conclusion first, followed by the reasoning.”

These memories are stored as Markdown files on your computer. When you return to a project, the plugin gives the agent the relevant working memory so you spend less time repeating context, rediscovering old decisions, or falling into the same traps.

### What does it actually do?

1. **Write things down:** when you say “remember that...”, the agent can write the information to local long-term memory.
2. **Organize conversations automatically (optional):** when automatic distillation is enabled, the plugin asks a model to select important decisions, facts, lessons, and unfinished tasks while the session is idle. It does not save every casual remark.
3. **Bring useful context back:** at the start of a new session, it injects personal preferences, current-project memory, open tasks, and recent logs within a fixed context budget.
4. **File away older material (optional):** when active project memory grows beyond a configured threshold, safe older entries can move to `ARCHIVE.md`. The original text remains searchable and recoverable.

One useful analogy is:

> Active `MEMORY.md` is your desk and `ARCHIVE.md` is your filing cabinet. The plugin keeps frequently used material on the desk, files older material away, and helps retrieve it later.

## How it works

![How opencode-mymemory works for an OpenCode user](docs/assets/how-it-works.en.svg)

Solid paths stay on the user's computer. The red box and dotted path show the only potentially networked step, which remains disabled until the user explicitly opts in. [PNG for release notes](docs/assets/how-it-works.en.png) · [Mermaid source](docs/diagrams/how-it-works.en.mmd) · [Technical architecture](docs/ARCHITECTURE.md)

### What does it not do?

- It does not send conversations to an external model by default. Automatic remote processing starts disabled.
- It does not preserve every chat message or permanently stuff complete transcripts into the prompt.
- It does not train or modify the model itself. Memory lives in local files.
- It does not make the model context window unlimited.
- Long-term memory archiving is not the same as OpenCode compacting the current conversation context.
- It does not replace Git, formal documentation, or a task-management system. It preserves the key information an agent needs to continue working effectively.

### The four kinds of information most users need to know

| Kind | Plain-language meaning | Typical examples |
|---|---|---|
| Global memory | Personal preferences that apply in every project | Response language, package-manager preference, working style |
| Project memory | Facts and decisions that belong only to the current project | Architecture constraints, important APIs, past pitfalls, current progress |
| Daily logs | What happened recently, for short-term continuity | Session summaries and pre-compaction handoffs |
| Scratchpad | The agent's cross-session to-do list | Unfinished work and next checks |

### The simplest way to get started

After installing the plugin and restarting OpenCode, run:

```text
/mymem
/mymem-doctor
```

Even with automatic distillation disabled, you can tell the agent:

```text
Remember: this project uses pnpm only and must remain compatible with Node.js 20.
```

This is a local, explicit memory write and does not require automatic processing. If you want the plugin to select important information from ordinary work conversations, enable it separately:

```text
/mymem-auto on
```

After enabling it, eligible conversation content is sent to the model endpoint shown by `/mymem-status`. Check the selected model, endpoint, and credential source before opting in.

Design lineage:

- **Explicit memory layer** (tools, injection, snapshots, and recovery), ported from [pi-memory](https://github.com/jayzeng/pi-memory), the most popular memory extension in the pi ecosystem.
- **Automatic distillation layer** (four working-memory classes, priority gate, and LLM judge/deduplication), ported from the author's pi-auto-memory extension and informed by the L1 extraction pipeline in [TencentDB-Agent-Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory).

## Features

- **13 tools:** `memory_write`, `memory_read`, `memory_list`, `memory_search`, `memory_forget`, `memory_restore`, `memory_unarchive`, `scratchpad`, `memory_status`, `memory_config`, `memory_import`, `memory_projects`, and `memory_skill`.
- **Built-in slash commands:** the plugin registers `/mymem*` commands for switches, model and endpoint selection, archive thresholds, diagnostics, and safe reset. Most users never need to edit JSON by hand.
- **Automatic memory distillation:** after explicit opt-in, idle conversations are distilled into `work_fact`, `work_task`, `work_method`, and `work_artifact` entries. Candidates below priority 70 are discarded; an LLM judge resolves each surviving item as `new`, in-place `update`, or `skip`.
- **Stable project identity:** a short hash of OpenCode's `project.id` separates projects with identical directory names while keeping a readable directory prefix. Project memory is organized into four sections and injected with project context.
- **Partitioned global memory:** automatically distilled global entries live under `## 自动提炼`, while manually written entries remain in the manual area (v2).
- **Segmented extraction:** conversations over 30K characters are processed in overlapping segments so early decisions are not lost (v2).
- **Cold-start import:** `memory_import` can inherit pi memory assets and project `AGENTS.md` files, with dry-run and idempotency support (v2).
- **Memory archiving and recovery:** after explicit opt-in, structured handoff artifacts are written before context compaction. When project memory grows, archival compression preserves original entries, writes a generated digest and pointer, and moves safe material to readable, searchable `ARCHIVE.md`. `memory_unarchive` restores entries explicitly; automatic resurfacing occurs only for one unambiguous candidate whose normalized content is exactly equal (v2).
- **L3 user profile:** slowly aggregates cross-project preferences behind an evidence threshold and injects the profile at the highest priority (v2).
- **BM25 retrieval:** `memory_search` combines exact substring matches with zero-dependency BM25 recall using CJK bigrams and Latin tokenization (v2).
- **Skill promotion:** after a two-stage confirmation, `memory_skill` can promote evidence-backed `work_method` entries into native OpenCode Skills. It checks all known Skill roots for conflicts and supports demotion and restoration (v2).
- **Exit summaries:** an LLM can write a `Session Summary` with Decisions, Lessons Learned, Notes, and Follow-ups to the daily log while the session is idle.
- **Cache-stable snapshot injection:** PROFILE, scratchpad, project memory, today's log, long-term memory, and yesterday's log are injected within a combined 16K-character cap and refreshed only at deliberate checkpoints.
- **No session side effects:** the plugin does not create or delete OpenCode sessions. Remote LLM calls use direct HTTP and do not create desktop pop-ups.
- **Plain Markdown storage:** everything lives under `~/.opencode-memory/` and remains readable, editable, and Git-friendly.
- **Recoverable deletion:** `memory_forget` supports global memory, project memory, logs, and scratchpad entries; deleted payloads are backed up under `recovery/` and can be restored to their original scope.
- **Multi-process safety:** read-modify-write operations, idle processing, imports, merges, compression, profile aggregation, and Skill mutations use cross-process locks. Stale locks can be reclaimed safely using PID and age checks.

## Installation

### Recommended: install the single-file release

Download `mymemory.js` and `mymemory.js.sha256` from GitHub Releases. Verify the SHA-256 checksum, then copy only `mymemory.js` into an official OpenCode plugin directory. Do not copy `store.ts`, `distiller.ts`, or `bm25.ts` separately; they are internal modules, not plugin entry points.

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

OpenCode automatically loads plugins from `~/.config/opencode/plugins/` according to its [official plugin directory convention](https://opencode.ai/docs/plugins/); no `opencode.json` change is required. For a project-local installation, use `<project>/.opencode/plugins/mymemory.js` instead.

### Build from source

```bash
bun install --frozen-lockfile
bun run check
# Then copy dist/mymemory.js to one of the plugin directories above.
```

Restart OpenCode. The first injection creates `~/.opencode-memory/` automatically. Run `/mymem` to confirm that the plugin and its commands are loaded.

> Upgrading from an early source-based installation: remove the old `./plugin/mymemory.ts` registration from `opencode.json`, then move the old `mymemory.ts`, `store.ts`, `distiller.ts`, and `bm25.ts` files out of the plugin directory before installing the single-file release. This prevents duplicate loading. Do not delete your `~/.opencode-memory/` data directory.

## Quick start

```text
You: Remember: I use pnpm, not npm.
AI: [calls memory_write] Saved to long-term memory (MEMORY.md).

# New session
You: Which package manager do I prefer?
AI: pnpm. (The relevant memory was injected automatically.)

# Automatic distillation: run /mymem-auto on, then work normally.
You: We decided to wrap daily_kline, weekly_kline, minute_kline, and northbound_flow in the data layer...
# When the session becomes idle, projects/<slug>/MEMORY.md gains an entry:
#   ## Decisions and conventions
#   <!-- 2026-08-06 00:28:39 [d2c16da1] -->
#   #work_fact The stock-analysis data layer consistently wraps the akshare APIs...
```

## Data layout

```text
~/.opencode-memory/
  MEMORY.md                  # Long-term memory (manual area + ## 自动提炼 partition)
  SCRATCHPAD.md              # To-do list
  PROFILE.md                 # L3 user profile: preferences, working style, and areas/projects of interest
  .state.json                # Session cursor, profile cadence/diagnostics, latest archive state per project
  daily/YYYY-MM-DD.md        # Daily logs with Session Summary, HANDOFF, and Pre-compact Archive entries
  projects/<name>-<id-hash>/MEMORY.md  # Project memory organized into four sections
  projects/<name>-<id-hash>/ARCHIVE.md # Monthly original entries plus digests; readable and searchable
  recovery/<uuid>.json       # Recoverable memory_forget payloads
  recovery/orphan-merge-*/   # Source directories preserved after project merges
  recovery/unregistered-skill-*/ # Generated content preserved after failed Skill registration
  skills-registry.json       # memory_skill promotion records
  auto-memory.json           # Optional credential, compression, and injection overrides
```

## Automatic distillation pipeline

> This automatic pipeline does not run by default. Only when `extraction.enabled=true` may idle extraction, exit summaries, profile aggregation, structured handoffs, and automatic archival compression initiate remote LLM requests. Explicit user actions such as `/mymem-compr now` do not depend on the automatic switch.

```text
Session becomes idle (session.idle)
  └─ Noise gate: fewer than 3 user messages or less than 200 user-text characters → skip
  └─ Extraction call 1 (deepseek-v4-flash, thinking off, JSON)
      Four classes + priority (<70 discarded) + project/global scope
      → 0–5 candidates; conversations over 30K characters are segmented
  └─ Judge call 2 (one batch; existing entries are BM25-pruned when a scope has >40 entries)
      Candidates + existing entries → new / in-place update / skip for each candidate
  └─ Write: project → sectioned projects/<slug>/MEMORY.md
            global  → MEMORY.md under ## 自动提炼
  └─ Archival compression when project memory exceeds the threshold
      Select safe entries → preserve originals in ARCHIVE.md → digest → pointer
  └─ Profile aggregation (at least 20 hours apart and only with new global evidence)
      Cross-day evidence → PROFILE.md
```

When enabled, a session typically makes **3–6 LLM calls** across extraction, judging, compression, profile aggregation, and exit summary, including bounded retries. The approximate cost is $0.01–$0.02 per session with the documented default service. With automatic processing disabled, automatic LLM calls are zero.

## Configuration

Use the OpenCode commands registered by the plugin. You do not need to create JSON or command files manually. Most users only need `/mymem`, `/mymem-doctor`, `/mymem-auto`, and `/mymem-status`; the other commands are maintenance options for long-running use.

| Command | What it does in plain language | When to use it | Sends content to a model? |
|---|---|---|---|
| `/mymem` | Opens the help and shows whether the plugin is responding | First installation or whenever you are unsure what to do next | No |
| `/mymem-doctor` | Checks directory write access, configuration validity, credentials, and plugin state | After installation, or when commands or automatic distillation do not work | No; it does not test the remote connection |
| `/mymem-status` | Shows automatic-feature state, model, endpoint, credential source, data directory, and current-project archive usage | To verify the current setup or diagnose why automation is inactive | No; secrets are never displayed |
| `/mymem-auto on` | Allows the plugin to select and organize important memories while a session is idle | When you do not want to say “remember this” every time | **Yes.** Eligible conversation content is sent to the configured endpoint afterward |
| `/mymem-auto off` | Stops automatic conversation processing; already saved memories remain intact | When going offline, controlling cost, or working with sensitive material | No automatic sending after it is disabled |
| `/mymem-compr on` | Allows older project material to move into `ARCHIVE.md` when active memory grows too long | For long-running projects with continuously growing memory | Yes, but only while automatic distillation and credentials are active |
| `/mymem-compr off` | Stops automatic archiving without deleting active or archived memory | When you want to decide manually when to archive | The command itself does not; enabled extraction may still make its normal remote calls |
| `/mymem-compr now` | Runs one archival pass for the current project without waiting for the threshold | When status shows a bloated memory file or after completing a major phase | **Yes.** It immediately sends safety-filtered candidates and generates an archive digest |
| `/mymem-thr 20000` | Sets the active-project-memory length that triggers automatic archival to about 20,000 characters | If the 12,000-character default is too early or too late; 12,000–20,000 is a practical starting range | No; it changes local configuration only |
| `/mymem-model deepseek-v4-flash` | Selects the compatible model used for extraction, judging, and summaries | When your service supports another model you want to use | Not while setting it; later remote work uses the selected model |
| `/mymem-endpoint https://...` | Selects the compatible API endpoint used for automatic processing | When using a custom service, proxy, or local compatible endpoint | Not while setting it; later remote work accesses the endpoint |
| `/mymem-reset` | Restores switches, model, and related settings to safe defaults | When configuration is confused and you want to start over | No; **existing memories are preserved** |

### Three common configurations

**1. Maximum privacy: remember only when explicitly asked**

Leave the defaults unchanged. Say “remember...” whenever something should be saved. Memory writes, reads, retrieval, and injection all remain local.

**2. Recommended for regular use: organize important information automatically**

```text
/mymem-doctor
/mymem-auto on
/mymem-status
```

This works well for people who use OpenCode frequently and continue the same project across many sessions.

**3. Long-running, large projects: also enable automatic archival**

```text
/mymem-auto on
/mymem-compr on
/mymem-thr 20000
/mymem-status
```

Archiving is not deletion. Originals move to `ARCHIVE.md` and remain searchable. The agent can call `memory_unarchive` to restore an entry when needed.

### Terms shown by `/mymem-status`

- `Automatic distillation`: whether the plugin asks a model to select information worth preserving while a session is idle.
- `Automatic compression`: whether the plugin may archive older material after active project memory grows too long.
- `Project archive usage`: current active project-memory characters, trigger threshold, and utilization. It is not model-token utilization.
- `NEARING TRIGGER`: active memory has reached 80% of the configured threshold.
- `TRIGGER DUE`: active memory has exceeded the threshold; the next eligible idle pass may attempt archival.
- `Eligible archive candidates`: entries that deterministic safety rules allow an LLM to consider. It does not mean those entries will definitely be archived.
- `Archived original entries`: original memories retained in the current `ARCHIVE.md`, excluding generated digests.
- `Credentials`: whether compatible model credentials were found. Only the source is shown; the actual secret is never displayed.

The commands invoke the schema-constrained `memory_config` tool. Configuration is updated through an in-process queue, cross-process lock, and atomic file replacement of `~/.opencode-memory/auto-memory.json`. Changes become active on the next hook or idle event and usually require no restart. If the user has already defined a command with the same name, the plugin does not overwrite it. [OpenCode custom commands](https://opencode.ai/docs/commands/) are prompt templates, so each configuration command asks the active agent to perform one constrained tool call.

API keys cannot be supplied through slash commands, preventing secrets from entering chat context or command history. The plugin prefers an existing OpenCode `opencode-go` credential. Advanced users may still provide custom credentials in a protected configuration file. Custom endpoints reject embedded usernames/passwords, query strings, and fragments.

“Archival compression” only maintains the current project's long-term memory files. It moves safety-filtered originals from active `MEMORY.md` to searchable and recoverable `ARCHIVE.md`, then retains a digest and pointer. It is **not** OpenCode conversation-context compaction, does not change the model context window, and does not force the file below the threshold. Automatic archival is attempted only when active content **exceeds** `triggerChars`; `/mymem-status` reports `NEARING TRIGGER` at 80%. `/mymem-compr now` is an explicit remote action that sends code-filtered candidates to the configured endpoint for selection and digest generation.

| Environment variable | Default | Description |
|---|---|---|
| `OPENCODE_PI_MEMORY_DIR` | `~/.opencode-memory` | Memory storage directory |
| `OPENCODE_PI_MEMORY_SNAPSHOT` | `stable` | `stable` uses checkpoint snapshots (recommended); `per-turn` rebuilds every turn |

`auto-memory.json` is the transparent persistence file behind slash commands. Advanced users can also override extraction credentials and v2 settings manually:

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

Both `extraction.enabled` and `compression.enabled` default to `false`. When automatic remote processing is enabled, configured credentials take precedence; otherwise the plugin reads the `opencode-go` key from `~/.local/share/opencode/auth.json`. Explicit memory writes, reads, search, snapshot injection, and recovery remain local. `memory_skill scan/propose` and `/mymem-compr now` are user-triggered remote calls and are identified as such in their tool descriptions.

Legacy basename-only project directories are never migrated silently. First call `memory_projects action=migration_plan`, then run `memory_projects action=migrate_legacy confirm=true` for explicit, merge-free renaming. If both legacy and stable directories exist, the tool refuses the migration and requires manual resolution.

File updates use an in-process queue, a cross-process exclusive lock, and atomic temporary-file replacement. Snapshot and BM25 caches are invalidated by file fingerprints and therefore observe writes made by other OpenCode processes. By default, `memory_search` scans only the latest 90 daily-log files. Set `dailyDays` explicitly from 0 to 3650 to avoid unbounded I/O as the log history grows.

## Privacy and security boundaries

- The default configuration makes no automatic LLM requests. `/mymem-auto on` or equivalent JSON must explicitly enable them. Compression may be configured in advance, but automatic archival runs only while both distillation and credentials are active.
- Explicit writes, reads, retrieval, injection, forget, restore, and unarchive operations use the local filesystem.
- After remote processing is enabled, relevant conversation text is sent to the configured OpenAI-compatible API endpoint. Non-loopback endpoints must use HTTPS.
- `memory_skill scan/propose` and `/mymem-compr now` are explicit remote actions. The latter sends only current-project candidates that pass deterministic code-level safety filters. Skill promotion requires a second content-hash confirmation and never overwrites a foreign Skill directory.
- Memory files may contain sensitive context. Never commit `~/.opencode-memory/` to a public repository; treat backups and synchronization as sensitive data.

## Architecture

```text
src/
  mymemory.ts    # Plugin entry: hooks, command registration, injection, compression, idle pipeline, and 13 tools
  store.ts       # Storage: slugs, entries, sections, atomic writes, import, merge/archive, profiles, Skill registry
  distiller.ts   # Extraction, judging, compression, profile, handoff, Skill prompts, robust JSON parsing, LLM calls
  bm25.ts        # Zero-dependency BM25 retrieval with CJK bigrams and Latin tokenization
```

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the complete concurrency, consistency, failure-recovery, and performance design.

## Testing

```bash
bun run check                               # strict typecheck + all offline tests + single-file build
RUN_LLM=1 bun test tests/integration.test.ts # 10 real-LLM integration tests; requires network and credentials
                                              # Run alone: sharing a process with unit tests contaminates test state
```

Release-candidate verification completed with 150 offline tests, 10 real-LLM tests, strict typechecking, and a clean frozen-lockfile installation. Coverage includes the SDK `{data,error}` contract; persistent idle cursors, retry, and cross-process deduplication; atomic writes and imports; concurrent atomic configuration updates, corruption protection, credential redaction, and hot reload; the shared structural parser; stable project identity and explicit migration; retryable project merges; scoped section restoration; archive read/search/unarchive; compression hard guards; profile evidence thresholds; Skill naming, frontmatter, and registry transactions; cross-process cache invalidation; and bounded retrieval. An isolated OpenCode 1.18.14 environment loaded the 594,862-byte release bundle, registered all 13 tools and all 9 `/mymem*` command names, and reported zero host errors.

## Relationship to pi-memory and pi-auto-memory

| Capability | pi-memory | pi-auto-memory | opencode-mymemory |
|---|---|---|---|
| Explicit memory tools | ✅ | — | ✅ (ported) |
| Cache-stable snapshot injection | ✅ | — | ✅ (ported) |
| Automatic four-class, priority-gated extraction | — | ✅ | ✅ (ported) |
| Judge-based new/update/skip deduplication | — | ✅ | ✅ (ported) |
| Exit summaries | ✅ | — | ✅ (ported) |
| Project-scoped memory | — | ✅ | ✅ (ported) |

## Roadmap / phase 3 candidates

- **Optional qmd vector semantic retrieval:** consider it when memory grows enough that BM25 recall is no longer sufficient and `memory_status` reports a `MEMORY.md` above 50 KB. Reuse pi-memory's Windows shim experience and preserve BM25 as the zero-dependency fallback.
- **Multi-device memory synchronization and a web management interface:** longer-term candidates.

Phase 3 is intentionally not being rushed. The current release remains a complete local-first memory system; semantic retrieval is a future recall enhancement for substantially larger memory collections.

## Credits

This project combines ideas from the following open-source projects, both under the MIT License:

| Project | License | Ideas adapted |
|---|---|---|
| [pi-memory](https://github.com/jayzeng/pi-memory) by jayzeng | MIT | Explicit memory tools, cache-stable snapshot injection, exit summaries, recoverable deletion |
| [TencentDB-Agent-Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory) by Tencent | MIT | L1 automatic distillation: four working-memory classes, priority gate, judge-based deduplication |

The implementation is a **clean rewrite and OpenCode adaptation**, not a source-code copy. It combines pi-memory's explicit memory and stable injection concepts with TencentDB-Agent-Memory's automatic extraction and deduplication design, then reimplements them for the OpenCode plugin system.

If these upstream projects are useful to you, please consider starring [pi-memory](https://github.com/jayzeng/pi-memory) and [TencentDB-Agent-Memory](https://github.com/TencentCloud/TencentDB-Agent-Memory).

## Versions

- **v0.2.0** (2026-08-07): phase 2's ten items plus slash-command configuration UX: partitioned global memory, segmented extraction, cold-start import, orphan-project cleanup, hybrid memory compression, L3 user profile, codegraph switch, Skill promotion, BM25 retrieval, `/mymem*` commands, and release engineering.
- **v0.1.0:** phase 1 with explicit memory tools, automatic distillation, and a 28-test baseline.

## License

MIT

See [`CONTRIBUTING.md`](CONTRIBUTING.md), [`SECURITY.md`](SECURITY.md), [`SUPPORT.md`](SUPPORT.md), and [`RELEASING.md`](RELEASING.md) for contribution guidelines, security reporting, support, and release procedures.
