- [x] TASK-195 · 2026-10-26 · REL (ADR-046 release gate) · `.github/workflows/ci.yml`, `apps/api/test/infra/workflows.test.ts` · **A `workflow_dispatch` of ci.yml keys its concurrency group on its SHA, so a later dispatch cannot cancel a release gate.** Verification: format:check, lint and typecheck locally; `workflows.test.ts` in the PR's CI run.

  - **Incident (2026-10-26):** v0.7.9's gate, dispatch run 40262713810 at 8cb6d434, was cancelled at 11:29Z by dispatch run 40307997760 at cfcbc77a. The group was `ci-<workflow>-<event>-<ref>` with `cancel-in-progress: true`, so two dispatches on `main` shared one group.
  - **Fix:** the group's last part is `github.sha` for `workflow_dispatch` and `github.ref` for every other event. Push, pull_request and schedule behave as before: a newer push to a branch still cancels its older run, and the nightly and a push to `main` still never cancel each other.
  - **Why not just `cancel-in-progress: false`:** a concurrency group holds one pending run, and a newer pending one replaces it. Only a per-SHA key keeps two gates apart.
  - **Test:** `workflows.test.ts` ("runs the full set nightly and on demand…") now also asserts the dispatch-on-SHA expression.
  - **Verification:** locally only format, lint and typecheck (owner ruling 2026-10-25). The YAML parses (PyYAML reads the group string intact). Unit tests: the PR's CI run.
