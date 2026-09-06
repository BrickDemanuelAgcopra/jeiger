# JEIGER — Completed Tasks

Append-only log, newest last. An entry is added only after the task's acceptance criteria have been executed and the output checked — never on intent (CLAUDE.md, Workflow).

Line format (CLAUDE.md, Task files):

```
- [x] TASK-### · date · PRD IDs · files · verification
```

Longer evidence (command output, migration logs, test summaries) goes in an indented block under its line.

---

- [x] TASK-001 · 2026-09-06 · CLAUDE.md (Monorepo, Task files) · PDD §16 deployables · feature map §0 · PRD §12 (gains §12.1) · 71 files, listed below · lint/typecheck/test/format gates green, 110 task lines seeded, ADR-001..009 committed

  **Prompt:** P01 · **Commits:** `cc669a8` chore(repo): bootstrap monorepo, `ca21d56` chore(repo): trim tsconfig to the specified strictness set.

  **Files touched**
  - Root config: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `.npmrc`, `.nvmrc`, `.editorconfig`, `.gitignore`, `.gitattributes`, `.oxlintrc.json`, `.prettierrc.json`, `.prettierignore`
  - Task files: `Pending_Tasks.md` (110 lines), `Completed_Tasks.md`
  - Docs: `docs/JEIGER_PRD.md`, `docs/JEIGER_PDD.md`, `docs/jeiger-feature-map.md` moved from root; `docs/IMPLEMENTATION_PLAN.md` added; `docs/adr/ADR-001..009.md` + `docs/adr/README.md`
  - Workspaces: `apps/{api,game,web,business,admin,mobile}` and `packages/{contracts,ui,config}` — `package.json`, `tsconfig.json`, `src/index.ts`, `README.md` each
  - Infra: `infra/README.md`, `.gitkeep` in `infra/{local,docker,k8s}`
  - CI: `.github/dependabot.yml` (weekly npm across root + every workspace, weekly github-actions)
  - `CLAUDE.md` — content unchanged; Prettier normalised blank lines around headings and fences so it passes `format:check`

  **Toolchain** (`pnpm add pkg@latest`, exact pins, all latest stable on 2026-09-06): turbo 2.10.12 · typescript 7.0.2 · oxlint 1.81.0 · prettier 3.9.6. Node pinned to 24.20.0 (current Active LTS) in `.nvmrc` and `engines`; pnpm 10.30.3 in `packageManager`.

  **APIs verified before use, not recalled:** turbo's task key is `tasks` (confirmed against `node_modules/turbo/schema.json`, whose `Pipeline` definition supplied `cache`/`persistent`/`dependsOn`/`outputs`); oxlint's `--deny-warnings` / `--no-error-on-unmatched-pattern` flags and `.oxlintrc.json` shape confirmed against `oxlint --help`, `node_modules/oxlint/configuration_schema.json` and `oxlint --print-config`; Node LTS channel confirmed against `nodejs.org/dist/index.json`.

  **Verification**

  ```
  $ pnpm install
    WARN Unsupported engine: wanted {"node":">=24.20.0"} (current v22.20.0)
    Scope: all 10 workspace projects — Done in 216ms
  $ pnpm outdated
    (no output — every pin is current)
  $ pnpm turbo run lint        → Tasks: 9 successful, 9 total   [ACCEPTANCE]
  $ pnpm turbo run typecheck   → Tasks: 9 successful, 9 total
  $ pnpm turbo run test        → Tasks: 9 successful, 9 total   (placeholders; real tests from P03)
  $ pnpm format:check          → All matched files use Prettier code style!
  $ grep -c '^- \[' Pending_Tasks.md → 110
  $ ls docs/adr/ADR-*.md | wc -l      → 9
  $ git status --porcelain | wc -l    → 0
  ```

  **Decisions recorded, not invented**
  - ADR-001..008 are transcribed from `docs/IMPLEMENTATION_PLAN.md` §0.3 with their stated reasons.
  - ADR-009's six defaults are appended to the PRD as **§12.1**, each mapped to its PDD §21 config key, so the six PRD §12 open questions are unblocked without being closed.
  - `docs/` is the single home for the three specs (no root duplicates) — CLAUDE.md already cites `docs/…` paths.
  - Node pinned to 24.20.0 although this machine runs v22.20.0: `pnpm install` warns but succeeds. **Upgrade local Node to 24.20.0 before TASK-002.**

  **Left for later prompts, deliberately:** no Dockerfiles or CI workflow (P06), no local infra compose (P02), no real presets in `packages/config` (P02), no app code — the nine workspaces are placeholders whose only job is to install, lint and typecheck.
