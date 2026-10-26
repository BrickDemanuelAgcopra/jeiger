# Proposal — one file per pending task and per open question

**Status: the task half is implemented (TASK-169b, prod operator 2026-10-25)**, with two
changes: `Pending_Tasks.md` stays as a static index of the Part headings (no task lines), and
each file says `Part: <key>` rather than `phase:`. The ticked plan lines went verbatim to
`docs/tasks/closed-plan-lines.md`. **The PRD §12 question half is still a proposal (TASK-148b,
prod operator 2026-10-23).** TASK-148 already did this for completed tasks
(`docs/tasks/completed/TASK-###.md`).

## Why

Every open pull request appends to the same three places: the end of
`Pending_Tasks.md`, the end of the PRD §12 table, and (until TASK-148) the end of
`Completed_Tasks.md`. Two open PRs that both append conflict, and under ADR-174 a
conflict costs one full cycle: merge `main` in, push, wait for a full CI run, post the
`+/-` comparison, wait for a fresh verdict, merge. On 2026-10-23 that happened to #139,
#134 and #137 in a row:

| PR   | Conflicted on                                  | Code conflicts |
| ---- | ---------------------------------------------- | -------------- |
| #139 | `Completed_Tasks.md`, `Pending_Tasks.md`       | none           |
| #134 | `docs/JEIGER_PRD.md` §12, `Completed_Tasks.md` | none           |
| #137 | `Completed_Tasks.md`, `Pending_Tasks.md`       | none           |

Each re-run was ~90–100 min of CI plus the verdict wait, run back to back. None was
caused by code. `main`'s ruleset does not require a branch to be up to date
(TASK-108h), so a PR with no conflict can merge on the run and verdict it already has.

## Layout

```
docs/tasks/pending/TASK-###.md      one open task (suffix letters kept: TASK-161a.md)
docs/tasks/pending/README.md        the line format and the rules below
docs/tasks/completed/TASK-###.md    unchanged (TASK-148)
docs/prd/questions/q####.md         one PRD §12 question, decided or open
docs/prd/questions/README.md        the row format and the numbering rule
```

- **A pending task file** holds the task's `- [ ] TASK-### · PRD IDs · scope ·
acceptance` line and its indented sub-bullets, byte for byte as today. Phase
  headings in `Pending_Tasks.md` become a `phase:` line in each file, so an index can be
  rebuilt by sorting.
- **Completing a task** is `git mv docs/tasks/pending/TASK-x.md` into
  `docs/tasks/completed/` (appending to the file if the ID already has entries) with
  the line rewritten to `- [x] TASK-### · date · …`. Two PRs completing two tasks touch
  two different files.
- **A question file** holds today's table row as a short document: a heading
  `# q1238 — <title>`, then `Status: open | decided (YYYY-MM-DD, by whom)`, `PRD IDs:`,
  `Found at: TASK-###`, and the body. PRD §12 keeps one paragraph stating the rule and
  linking the directory.
- **Numbering:** a new question takes the next free number. Two PRs taking the same
  number add the same file name, which git reports as an add/add conflict. That is the
  one conflict left, it is rare, and the fix is renaming one file.
- **Nothing generated is committed.** A generated `Pending_Tasks.md` index would bring
  the conflict back. Anyone who wants the list in one place runs
  `ls docs/tasks/pending`, or a small script that prints the lines in phase order.

## What reads these files today and would change

| Reader                                                                             | Reads                          | Change                                                |
| ---------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------------- |
| `apps/api/test/quality/testing-strategy.test.ts`                                   | `Pending_Tasks.md`, PRD        | waiver's task must exist in `docs/tasks/pending/`     |
| `apps/admin/test/unit/nav.test.ts`                                                 | `Pending_Tasks.md`             | a node's task must be a file in `docs/tasks/pending/` |
| `apps/admin/turbo.json` (TASK-148b)                                                | `Pending_Tasks.md` as an input | `$TURBO_ROOT$/docs/tasks/pending/**`                  |
| `apps/api/test/integration/media-storage-diet.integration.test.ts`                 | `Pending_Tasks.md`             | read the task's file                                  |
| `apps/api/test/quality/claude-md.test.ts`                                          | the completed layout           | extend to pending and questions (below)               |
| `ci.yml` `changes` (docs-only rule)                                                | `\.md$`                        | nothing: every new file is `.md` under `docs/`        |
| `CLAUDE.md` (Workflow, Task files), `.claude/rules/*`, `docs/ops/PROD-OPERATOR.md` | the file names                 | reworded; CLAUDE.md stays under its 250-line budget   |

## Tests that would guard it

1. **`claude-md.test.ts`**: no root `Pending_Tasks.md`; every file in
   `docs/tasks/pending/` holds exactly one `- [ ]` line and it names the file's own ID;
   no ID is both pending and completed with an open `- [ ]` line; every file in
   `docs/prd/questions/` is named `q<number>.md` and its heading carries that number.
2. **A new `prd-questions.test.ts`**: every `q####` cited anywhere in `docs/`,
   `apps/**/src`, `infra/` and `.claude/` has a file (catches a reference to a question
   that was never written down); `Status:` is one of the closed values.
3. **The existing waiver test** (`testing-strategy.test.ts`) keeps its meaning: a waiver
   naming a task that is no longer pending fails.

## Migration

One PR, generated by a script that splits the two documents byte for byte (the TASK-148
split of `Completed_Tasks.md` is the precedent), with a check that joining the new files
in order reproduces every line of the old ones. It lands when no other PR is open, or
the open ones take `main` once more, for the last time.

## What it changes for the two operators

- **Most PRs would stop needing a re-merge.** A PR that does not conflict merges on the
  green run and the verdict it already has: no `main` merge, no `+/-` comparison and no
  second verdict. Whether a PR that is behind `main` but conflict-free may merge without
  a fresh run is the prod operator's call (today: a re-merge always needs the comparison
  and a fresh verdict, `rebase-standing-rule`).
- The `Completed_Tasks` move needed by every task becomes a rename.

## Decisions needed

1. Owner: accept the layout (and the end of the two root files).
2. Prod operator: whether a conflict-free PR that is behind `main` may merge on its
   existing verdict and green run.
3. Both: whether the PDD and feature map, which PRs edit in the middle rather than at the
   end and which conflicted on none of the three PRs above, stay as they are (proposed:
   yes).
