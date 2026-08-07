# Architecture

This document records the release-critical boundaries and invariants of opencode-mymemory 0.2.x.

## Technical architecture diagram

![opencode-mymemory 0.2.x technical architecture](assets/technical-architecture.svg)

Blue denotes OpenCode host surfaces, purple the bundled plugin modules, amber the persistence boundary, green the local source of truth, and red the optional HTTPS trust boundary. The diagram describes the shipped 0.2.x architecture only; qmd/vector retrieval remains a roadmap item. [PNG for release notes](assets/technical-architecture.png) · [Mermaid source](diagrams/technical-architecture.mmd)

## Components

```text
OpenCode host
  └─ dist/mymemory.js
       ├─ mymemory.ts   slash-command registration, hooks, tool contracts, orchestration, caches
       ├─ store.ts      parsing, project identity, locking, atomic persistence, recovery
       ├─ distiller.ts  opt-in remote LLM calls, validation, bounded prompts
       └─ bm25.ts       dependency-free local lexical retrieval

~/.opencode-memory/
  ├─ MEMORY.md / PROFILE.md / SCRATCHPAD.md / daily/
  ├─ auto-memory.json
  ├─ projects/<readable-name>-<project-id-hash>/
  ├─ recovery/
  └─ .state.json
```

The GitHub Release artifact is a single bundled JavaScript file. Internal source modules are not independent OpenCode plugins.

## Core invariants

1. **Local-first:** automatic network processing is off until explicitly enabled. Local tools do not require an LLM.
2. **Project isolation:** project directories use a readable Unicode prefix plus a hash of OpenCode's stable project id. Legacy basename-only data is never merged silently.
3. **No lost file updates:** every read-modify-write operation uses an in-process queue, a cross-process exclusive lock, and temporary-file replacement.
4. **Recoverable multi-file workflows:** archive/unarchive, restore, import, merge, and Skill mutations are ordered or deduplicated so retries complete work without overwriting foreign data.
5. **Untrusted model output:** parsed LLM output is schema-checked and then constrained again by deterministic code guards before mutation.
6. **Bounded automatic work:** conversation segmentation, judge inputs, profile/Skill/archive prompts, archive batch size, snapshot size, and default daily search all have hard limits.
7. **Observable privacy:** remote calls are explicit in configuration or tool descriptions, non-loopback endpoints require HTTPS, and credentials are never logged.
8. **Safe configuration UX:** `/mymem*` commands call the schema-constrained `memory_config` tool. Configuration writes use the same cross-process lock and atomic replacement as memory writes; malformed JSON is preserved unless the user explicitly runs reset, and reset never touches memory data.

## Configuration command flow

```text
/mymem-* command registered by the plugin config hook
  -> fixed prompt template with untrusted $ARGUMENTS
  -> memory_config tool schema and deterministic validation
  -> auto-memory.json read-modify-write under cross-process lock
  -> next hook/idle reads the new settings (no plugin restart required)
```

API keys are deliberately excluded from slash-command arguments and all status/doctor output. The plugin does not overwrite an existing command with the same name. Custom endpoints reject embedded credentials, query strings, fragments, and non-loopback plain HTTP.

## Consistency model

Markdown files are the source of truth. In-memory snapshots and BM25 indexes are disposable accelerators. Each cache entry records file metadata (`size`, `mtime`, `ctime`, inode where available); a change from another OpenCode process invalidates it. If an input changes while a cache is being built twice in succession, the result is served once but deliberately not retained as current.

Cross-process locks are advisory files created with exclusive-create semantics. Same-host abandoned owners are detected by PID; malformed or foreign-host locks use a bounded stale timeout. Lock release verifies a random ownership token before unlinking.

Multi-file operations favor data preservation:

- compression writes original archive blocks, digest, and pointer before removing active entries;
- unarchive appends an active copy before removing the archive copy and deduplicates by id;
- restore claims its recovery record, skips blocks already present, and can recover a claim left by a crashed process;
- imports use deterministic source-derived ids plus a workflow lock;
- project merge preserves ids, skips already-copied identical entries, rejects conflicting ids, and moves the source directory into recovery;
- Skill registry failures roll directory changes back or move newly generated content into recovery.

## Performance budgets

| Path | Bound or complexity |
|---|---|
| Injected memory snapshot | 16,000 characters total |
| Conversation extraction | At most 8 overlapping segments |
| Judge input | BM25-pruned to 25 existing entries per large scope |
| Archive selection | 100 candidates presented; at most 30 entries moved per pass |
| Archive digest | 2,000 characters per selected entry |
| Profile aggregation | Latest 200 profile/global entries per input group |
| Skill detection | Latest 100 method entries |
| Daily search | Latest 90 files by default; caller max 3,650 |
| BM25 cache | Lazy inverted index per active memory file, file-fingerprint invalidated; queries visit matching postings only |

Markdown persistence intentionally favors auditability and portability over database-scale asymptotics. A write is `O(file size)` because the complete file is replaced atomically; an uncached search is `O(scanned text)`. This is appropriate for personal memory files, while `memory_status` warns when global memory exceeds 50 KB and project compression is available as an explicit opt-in. A database or vector store is deliberately outside the 0.2.x scope.

## Failure policy

Automatic hooks never block the OpenCode conversation on an LLM failure. A transport or parse failure does not advance the extraction cursor and is retried on a later idle event. Successful empty extraction is recorded so unchanged sessions do not loop indefinitely. Explicit tools return actionable errors to the caller.

Corrupted primary memory remains visible as a file error rather than being silently replaced. The disposable `.state.json` cursor may reset if corrupted; memory Markdown and recovery records are not treated as disposable.
