# JEIGER — Completed Tasks

One file per task, `TASK-###.md` (suffix letters kept: `TASK-117v.md`). An entry is written only after the
task's acceptance criteria have been executed and the output checked — never on intent (CLAUDE.md, Workflow).

Line format (CLAUDE.md, Task files):

```
- [x] TASK-### · date · PRD IDs · files · verification
```

Longer evidence (command output, migration logs, test summaries) goes in an indented block under its line.
A task recorded more than once (a follow-up on the same ID) keeps its entries in one file, oldest first.

**Why one file per task (prod operator, 2026-10-22; TASK-148).** Until TASK-148 this was a single append-only
`Completed_Tasks.md` in the repo root. Every PR appended to its end, so any two open PRs conflicted there, and
under the two-operator workflow (ADR-174) each conflict meant a rebase, a fresh `+/-` cmp and a fresh verdict
before the merge. A new file per task cannot conflict with another task's. The split kept every entry's bytes;
the old file's history is `git log -- Completed_Tasks.md`.
`apps/api/test/quality/claude-md.test.ts` keeps the layout: no root `Completed_Tasks.md`, and every file here
holds only entries for the ID it is named after.
