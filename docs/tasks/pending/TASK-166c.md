- [ ] TASK-166c · PDD §16 · **The CI boxes' runner scripts drifted from main; main takes the box edits** (prod operator's read-back after TASK-166b, 2026-10-28). `/root/ci-runner/ci-runner.sh` and `instance.sh` on jeiger-ci matched no commit in git. Read-only on both boxes, 2026-10-28 ~18:20Z (`sudo sha256sum` in `/root/ci-runner`; exact bytes via `base64`):

  | file                                                               | main (bd51004f)    | jeiger-ci (box A) | jeiger-ci-b (box B) |
  | ------------------------------------------------------------------ | ------------------ | ----------------- | ------------------- |
  | ci-runner.sh                                                       | `66167053…`        | `06729547…`       | `e2b7494e…`         |
  | instance.sh                                                        | `1e33bd74…`        | `22867cbc…`       | `22867cbc…`         |
  | Dockerfile, README.md, entrypoint.sh, job-started.sh, versions.env | equal on all three |                   |                     |

  The difference is three hunks:
  1. `instance.sh` (both boxes) and `ci-runner.sh`'s registry-mirror `docker run` (both boxes): main holds each command with its `\`-newline continuations collapsed into runs of spaces, the trace of a patch whose backslashes were eaten when it was written. The boxes hold the continuations. Same command either way.
  2. **`ci-runner.sh` `turbo_cache` (box A only, edited on the box 2026-10-25 16:39 CET): the cache directory is owned by uid 1001, not 1000.** `ducktors/turborepo-remote-cache:2.14.4` runs as `app` (uid 1001: `docker exec ci-turbo-cache id` on box A, 2026-10-28). A directory it cannot enter answers every artifact request with a 500 (EACCES), while `/v8/artifacts/status` still says "enabled". Box A's `/srv/turbo-cache` is `1001:1001 700` today. Main's `install -d -o 1000 -g 1000` would build a broken cache on a fresh box. Box B runs no cache, so its copy never needed the fix.

  **Choice (a): the box edits are wanted.** This change makes main's two files box A's bytes exactly (`06729547…`, `22867cbc…`), so box A already equals main once this merges. Box B still holds the pre-fix `ci-runner.sh` (`e2b7494e…`); the DRAFT block `infra/ci-runner/evidence/box-b-sync-2026-10-28.blocks.txt` copies main's directory to it. That's a script copy, with no `host` run and no runner restart: `instance.sh` on box B already equals the new main, and `ci-runner.sh` only runs when invoked.
  - **Acceptance:** `sudo sha256sum` of `ci-runner.sh`, `instance.sh` and `versions.env` on BOTH boxes equal main's, pasted here. Box A at merge; box B after its acked block.
  - **Blocks:** the box-A runner-placement block's Part A (`ops/ci-box-a-runners`) runs `host` from `/root/ci-runner`. Its R found box A's copy off main, so A waits for this change.
  - TASK-166b stays open until this is resolved (prod operator).

Part: Part G
