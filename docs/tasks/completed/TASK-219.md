- [x] TASK-219 · 2026-10-29 · CLAUDE.md (no unresolved high/critical advisories) · PRD §12 q164 · **The audit gate accepts GHSA-qr28-fpjm-wq7f (`decode-uri-component`, high) until the Expo SDK 58 upgrade, TASK-218** (prod operator's ruling, option (c), 2026-10-29). Files: root `package.json` (`pnpm.auditConfig.ignoreGhsas` gains one id, and nothing else in it or the lockfile changes), `docs/security/dependency-exceptions.md` (a row and the reasoning), `docs/tasks/pending/TASK-218.md`.

  ### Why
  - The advisory was published 2026-10-29T16:41:28Z. It turned the `pnpm audit --audit-level=high` gate (`ci.yml`, job "Dependency audit") red on every pull request and on `main`'s push run 40931739840 at `d15be6c8`, which blocked every merge.
  - **(a) An upgrade inside SDK 57 is impossible:** expo-router 57.0.25 through 57.0.29 declare `query-string ^7.1.3`, and 7.1.3 (the last 7.x) declares `decode-uri-component ^0.2.2`.
  - **(b) An override to the patched 0.5.1 breaks the app:** 0.5.1 is ESM-only. `query-string`'s `require()` gets `{ __esModule, default }`, and calling it throws `TypeError` (probed under Node v22.20.0).
  - **(d)**, patching `query-string`, was rejected by the operator.
  - **Reach:** `apps/mobile` only (`pnpm why -r`). No image installs it; the worst case is a crafted link slowing parsing on the receiving user's own device. The full analysis is in `dependency-exceptions.md`.

  ### Evidence
  - Local: `pnpm audit --audit-level=high` exit 0, "19 vulnerabilities found · Severity: 3 low | 13 moderate | 3 high (3 ignored)".
  - Local: lint, typecheck and format only (owner rule).
  - The PR's CI run: "Dependency audit" green, plus lint and typecheck.
