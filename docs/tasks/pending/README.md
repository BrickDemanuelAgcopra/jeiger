# JEIGER — Open Tasks

One file per open task, `TASK-###.md` (suffix letters kept: `TASK-169a.md`). `Pending_Tasks.md` in the repo
root is the index: the rules and the Part headings, no task lines.

File format:

```
- [ ] TASK-### · PRD IDs · scope · acceptance
  indented lines under the entry belong to it

Part: <key>
```

`<key>` is a heading of `Pending_Tasks.md` up to the em dash after its name: `★ FIRST PRIORITY`, `Part A` … `Part H`, or any
Part a later task adds there. Notes longer than the entry go below the `Part:` line.

**Closing one:** `git mv docs/tasks/pending/TASK-###.md docs/tasks/completed/`, tick the entry and write the
evidence under it (`completed/README.md`). Six open IDs already have progress recorded in `completed/` (108k,
108z, 109a3, 112, 117s, 148b): for those, append the ticked entry to the completed file and delete this one.

**Why one file per task (prod operator, 2026-10-25; TASK-169b).** Until TASK-169b every open task was a line in
`Pending_Tasks.md`; every pull request added or ticked one, so any two open PRs conflicted there — the
`Completed_Tasks.md` problem TASK-148 solved for records, on the other file. A new file per task cannot conflict
with another task's. The ticked plan lines the old file held are `docs/tasks/closed-plan-lines.md`, verbatim.
`apps/api/test/quality/claude-md.test.ts` keeps the layout: no task line in `Pending_Tasks.md`, and every file
here named for the one open entry it holds, with a `Part:` that names a heading of the index.
