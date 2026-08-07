# Diagram sources

These Mermaid files are the canonical sources for release diagrams describing opencode-mymemory 0.2.x:

- `how-it-works.en.mmd`: user-facing English workflow;
- `how-it-works.zh-CN.mmd`: user-facing Simplified Chinese workflow;
- `technical-architecture.mmd`: maintainer-facing technical architecture.

Generated SVG and PNG files live under `docs/assets/`. Do not edit generated assets by hand. Render them with Mermaid CLI 11.16.0 from the repository root:

```powershell
npx.cmd -y @mermaid-js/mermaid-cli@11.16.0 -i docs/diagrams/how-it-works.en.mmd -o docs/assets/how-it-works.en.svg -b white -w 1800
npx.cmd -y @mermaid-js/mermaid-cli@11.16.0 -i docs/diagrams/how-it-works.en.mmd -o docs/assets/how-it-works.en.png -b white -w 1800 -s 1.5
npx.cmd -y @mermaid-js/mermaid-cli@11.16.0 -i docs/diagrams/how-it-works.zh-CN.mmd -o docs/assets/how-it-works.zh-CN.svg -b white -w 1800
npx.cmd -y @mermaid-js/mermaid-cli@11.16.0 -i docs/diagrams/how-it-works.zh-CN.mmd -o docs/assets/how-it-works.zh-CN.png -b white -w 1800 -s 1.5
npx.cmd -y @mermaid-js/mermaid-cli@11.16.0 -i docs/diagrams/technical-architecture.mmd -o docs/assets/technical-architecture.svg -b white -w 2200
npx.cmd -y @mermaid-js/mermaid-cli@11.16.0 -i docs/diagrams/technical-architecture.mmd -o docs/assets/technical-architecture.png -b white -w 2200 -s 1.5
```

The user-facing diagrams deliberately avoid implementation terminology. The technical diagram must describe the shipped architecture only: future qmd/vector retrieval belongs in the roadmap until it is implemented. Every change to data flow, network boundaries, persistence, hooks, tools, commands, or concurrency must include a diagram-impact review.
