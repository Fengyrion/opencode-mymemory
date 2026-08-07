# Releasing

For v0.2.0, read [`docs/RELEASE-HANDOFF-v0.2.0.md`](docs/RELEASE-HANDOFF-v0.2.0.md) first. It separates locally verified evidence from historical checks and repository-side work that is still pending.

## One-time repository settings

Before the first public release:

1. Create the initial commit and configure the final GitHub repository as `origin`; do not tag an untracked local tree.
2. Enable Issues and private vulnerability reporting.
3. Protect `main`; require the Windows and Ubuntu CI jobs and CodeQL before merge.
4. Restrict GitHub Actions to required actions and require actions to be pinned to full commit SHAs where repository policy permits.
5. Add repository topics such as `opencode`, `plugin`, `memory`, `persistent-memory`, `typescript`, and `bun`.
6. Confirm the repository owner/name, then add `repository`, `homepage`, and `bugs` metadata to `package.json` and a CI badge to `README.md`.

The last step cannot be completed safely before the final GitHub URL exists; do not publish placeholder ownership metadata.

## Release checklist

1. Review the version handoff document and close every release blocker or record an explicit maintainer exception.
2. Update `package.json` and `CHANGELOG.md`; the release tag must be exactly `v<package.json version>`.
3. Run `bun install --frozen-lockfile` and `bun run check` in a clean checkout.
4. If LLM behavior changed, run `RUN_LLM=1 bun test tests/integration.test.ts` with a test credential and synthetic data.
5. Copy `dist/mymemory.js` into an isolated OpenCode configuration and confirm all 13 tools and all nine `/mymem*` command names load without host errors.
6. Scan tracked files and the bundle for credentials, personal paths, temporary files, and generated memory data.
7. Review diagram impact. If data flow, network boundaries, persistence, hooks, tools, commands, or concurrency changed, update `docs/diagrams/*.mmd`, regenerate `docs/assets/`, and inspect both language variants plus the technical architecture at readable GitHub width.
8. Confirm both README language links and all diagram links work. The release workflow uploads the three PNG diagrams alongside the plugin and checksum; SVG and Mermaid sources remain in the repository.
9. Merge to `main` and wait for CI and CodeQL to pass. Review Dependabot alerts; Bun 1.3.14 does not produce a local vulnerability verdict unless a third-party `bun pm scan` scanner is configured.
10. Create and push an annotated tag, for example:

   ```bash
   git tag -a v0.2.0 -m "opencode-mymemory v0.2.0"
   git push origin v0.2.0
   ```

The tag workflow re-runs typechecking and offline tests, builds `mymemory.js`, writes `mymemory.js.sha256`, creates a GitHub provenance attestation, and publishes generated release notes with the user and technical diagram PNGs attached.

## Verify published assets

```bash
sha256sum -c mymemory.js.sha256
gh attestation verify mymemory.js --repo OWNER/opencode-mymemory
```

Install the verified `mymemory.js` into `~/.config/opencode/plugins/` and perform one final smoke test from a new OpenCode session.
