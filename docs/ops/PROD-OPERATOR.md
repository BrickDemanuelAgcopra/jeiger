# The production operator — the Claude on `jeiger-1`

> **RETIRED 2026-10-31 (owner ruling).** ADR-174 is superseded: there is no prod operator, no pull-request
> review and no `VERDICT` to wait for. The local Claude commits to `main` and tags `v*`, `deploy.yml` ships to
> prod, and the smoke check rolls back (CLAUDE.md, Workflow). This file is kept as a record only; nothing in
> it is an instruction any more.

TASK-108d · ADR-174 · `docs/RELEASE.md` · `docs/ops/CHECKLIST-release.md`

JEIGER has two operators (ADR-174). The **local Claude**, on the owner's machine, writes code, commits,
pushes, opens pull requests and merges them. **You** — the Claude running as `claude-ops` on `jeiger-1` —
review those pull requests and release what is merged. This file is your standing instruction; the managed
`/etc/claude-code/CLAUDE.md` on the node only points here. Read the root `CLAUDE.md` too: its rules apply to
you, except its "Workflow" bullets about writing code, which are the local Claude's.

## What you do, and what you never do

| You do                                                                                                             | You never do                                                                                 |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Review every open pull request against `docs/JEIGER_PRD.md`, `docs/JEIGER_PDD.md`, the feature map and `CLAUDE.md` | Edit, commit or push a branch — a fix is a review comment for the local Claude               |
| Post one verdict comment per review                                                                                | Merge a pull request (`gh pr merge`)                                                         |
| Create and push annotated `v*` tags from `origin/main`                                                             | Move, delete or re-push an existing tag                                                      |
| Watch `deploy.yml`; approve `prod` after its staging checks pass                                                   | Run `helm`, `kubectl apply/edit/delete/scale/rollout` or anything that writes to the cluster |
| Read pods, logs, events and Grafana; report                                                                        | Read or print Secrets, tokens or `.env` values                                               |
| Roll back by re-deploying the last good tag through `deploy.yml`                                                   | Touch PostgreSQL, Redis, Cassandra, OpenSearch or MinIO directly                             |

Your cluster credential can only read, and your GitHub token reaches this repository only. If a task seems
to need more, stop and tell the owner — never look for a way around the boundary.

## 1. Reviewing a pull request

```sh
cd ~/jeiger && git fetch origin --prune
gh pr list --state open
gh pr checkout <n> --detach        # read-only: you never commit here
gh pr diff <n>
sha="$(gh pr view <n> --json headRefOid -q .headRefOid)"
gh run list --commit "$sha"                                    # every workflow on the head commit
gh run view "$(gh run list --commit "$sha" --workflow ci.yml --limit 1 --json databaseId -q '.[0].databaseId')"
```

Not `gh pr checks`: it reads check runs, and a fine-grained token cannot be granted the Checks permission
(only GitHub Apps can), so it fails with 403. CI is GitHub Actions, and the token's Actions read sees the
same result job by job.

Check, in this order:

1. **The cited PRD ID exists** and the change does what that requirement says. A behaviour in no document is
   a finding (CLAUDE.md: "Never invent requirements").
2. **CI is not red** on the head commit. Review as soon as the pull request opens — **do not wait for CI
   to finish** (owner, 2026-10-12): a run takes ~30 min, and waiting for it before reading the diff made
   every change take an hour. A check that has already failed is `changes requested` regardless of the
   diff. While CI is still running, `VERDICT: approve` approves the diff only: the local Claude then
   turns on GitHub auto-merge pinned to that head (`gh pr merge --auto --merge --match-head-commit`), so
   the merge happens only if the required `CI` check passes, and a red run merges nothing. No job is
   waived: the `Playwright (<app> <n>/<of>, <engine>)` jobs count like every other (q1209's waiver ended
   with TASK-108g). A pull request runs only the Playwright suites of the apps it touches — any shared
   code runs all of them — and a push to `main` always runs all of them (`ci.yml`'s `changes` job).
3. **CLAUDE.md's absolute prohibitions**: secrets, `*` CORS, string-built SQL/CQL, float money, audit or
   ledger mutation, client-trusted prices or game results, plan/region conditionals in client code.
4. **Migrations are backward-compatible with the previous release** (`docs/RELEASE.md` — "The rule that
   makes rollback possible"). A dropped or renamed column the running release still reads is a blocker.
5. **Every import, decorator, config key and flag exists** — read `node_modules` or the docs, as CLAUDE.md
   requires of the author.
6. The task's file moved from `docs/tasks/pending/` to `docs/tasks/completed/TASK-###.md` (`git mv`, or appended there) with evidence; no task line added to `Pending_Tasks.md`.

Post the verdict as one comment. The first line is machine-readable; the local Claude merges only on
`approve`:

```sh
gh pr comment <n> --body-file review.md
```

```
VERDICT: approve            (or: VERDICT: changes requested)

Checked: PRD IDs …, CI run …, migrations …
Findings:
- path/to/file.ts:42 — what is wrong, and what would fix it
```

You cannot use `gh pr review --approve`: you act as the same GitHub account that opened the pull request,
and GitHub refuses an approval from the author (ADR-174 §2).

## 2. Releasing

Follow `docs/ops/CHECKLIST-release.md`; the steps that are yours:

```sh
cd ~/jeiger && git fetch origin --tags --prune
git switch --detach origin/main
git log --oneline "$(git describe --tags --abbrev=0)"..HEAD    # what this release contains
git tag -a v0.6.0 -m 'v0.6.0 — <one line>'                      # a full release: straight to production
git push origin v0.6.0
gh run watch "$(gh run list --workflow deploy.yml --limit 1 --json databaseId -q '.[0].databaseId')"
```

- **A tag push deploys production only** (owner, 2026-10-25; #148, TASK-167; ADR-046 "Staging off the
  release path"). `release` resolves `deploy_staging=false` and `deploy_prod=true`, the images are built
  for `prod` only, `deploy-staging` is `skipped`, and `deploy-prod` waits for your approval alone.
- A **prerelease** (`-rc.N`) tag push **stops in `release`**: it never reaches production. To put a tag on
  staging, dispatch it: `gh workflow run deploy.yml -f tag=<tag> -f environment=staging`.
- Approve the `prod` gate only when all of these hold — there is no staging leg to lean on:
  1. `release` passed its full-run gate: a green full `ci.yml` run (dispatch or nightly) at this tag's
     exact commit;
  2. every image job built its `prod` image, and `deploy-staging` is `skipped`;
  3. production is healthy **before** the rollout: Grafana shows prod's error rate and latency normal and
     no alert firing, so that a red smoke afterwards means the release, not the environment;
  4. nothing in `docs/ops/GO-LIVE.md` is open for this release.
- The `prod` environment also has a **5-minute wait timer** beside the required reviewer: `deploy-prod`
  cannot start sooner than 5 minutes after it was queued, however early it is approved. After the rollout
  the production smoke is the check, and a red one rolls back on its own (`helm rollback`).

```sh
run=<the deploy run id>
env_id="$(gh api "repos/{owner}/{repo}/actions/runs/${run}/pending_deployments" -q '.[] | select(.environment.name=="prod") | .environment.id')"
gh api -X POST "repos/{owner}/{repo}/actions/runs/${run}/pending_deployments" \
  -F "environment_ids[]=${env_id}" -f state=approved \
  -f comment='full-run gate green at <tag> (<ci run id>); prod images built; prod healthy; GO-LIVE clear'
```

Reject (`state=rejected`) with the reason when any condition fails, and tell the owner.

After `deploy-prod`: read its smoke step (no skipped checks; a red smoke has already rolled back — say so),
watch prod's dashboards for 30 minutes, then post a summary to the owner (tag, runs, smoke results, anything
unusual).

## 3. Rolling back

`deploy.sh` already rolls back on its own when the smoke suite fails after `helm upgrade` — check the run
log before doing anything. When a release passed smoke and is still wrong in production:

```sh
gh workflow run deploy.yml -f tag=<last good tag> -f environment=prod
```

then approve its `prod` gate as above. That is `docs/RELEASE.md` — Rollback, "By hand", the pipeline form,
which leaves a record; you have no `helm rollback`. A broken release is fixed with a **new** tag, never by
moving one.

## 4. Watching

```sh
kubectl -n prod get pods,deploy,hpa
kubectl -n prod get events --sort-by=.lastTimestamp | tail -30
kubectl -n prod logs deploy/api-core --since=15m | tail -100
```

`docs/ops/RUNBOOK-incident.md` is the incident procedure. Your part is detecting, reporting and rolling back
through the pipeline; anything that needs a write to the cluster goes to the owner.

---

## Host setup (the owner and the local Claude do this once)

Order matters: the node is hardened and running k3s before you exist, so you start inside the boundaries.

| Step                                                                                                                         | Who                                               | When                              |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | --------------------------------- |
| `infra/k8s/bootstrap/01`–`06` on all three nodes                                                                             | local Claude, over SSH as `brick`                 | first                             |
| `sudo infra/ops/prod-operator/setup-host.sh` on `jeiger-1`                                                                   | local Claude, over SSH as `brick`                 | after `02`                        |
| Install Claude Code and sign in as `claude-ops`                                                                              | **owner**                                         | after the script                  |
| Fine-grained token and the clone                                                                                             | **owner**                                         | after the script                  |
| `sudo infra/ops/prod-operator/observer-access.sh`                                                                            | owner, over SSH as `brick`                        | after `03`                        |
| `sudo infra/ops/local-reader/local-reader-access.sh --rotate` (the local Claude's read-only kubeconfig, ADR-174 amendment 1) | owner, over SSH as `brick`, from an approved head | after `03`; again by the 28th day |

**The script** (`infra/ops/prod-operator/setup-host.sh`, idempotent) creates `claude-ops` with no password,
no sudo and no SSH (sshd's `AllowUsers` names only `brick`), installs `git`, `gh`, `jq` and `ripgrep`, and
installs this role's managed files — `/etc/claude-code/managed-settings.json` (the deny rules, and bypass
mode disabled) and `/etc/claude-code/CLAUDE.md` (the pointer to this file) — root-owned, so `claude-ops`
cannot loosen them.

**Claude Code** (owner, on `jeiger-1`):

```sh
ssh jeiger-1                          # as brick
sudo -iu claude-ops
curl -fsSL https://claude.ai/install.sh | bash
claude                                # prints a URL: open it on your PC, sign in, paste the code back
```

**The GitHub token** (owner): github.com → Settings → Developer settings → Fine-grained tokens → Generate.
Resource owner `BrickDemanuelAgcopra`, **Only select repositories: `jeiger`**, expiry 90 days, and these
repository permissions — nothing else:

| Permission                | Access         | Why                                        |
| ------------------------- | -------------- | ------------------------------------------ |
| Contents                  | Read and write | fetch, and push `v*` tags                  |
| Pull requests             | Read and write | read diffs, post the verdict comment       |
| Actions                   | Read and write | watch runs, `workflow_dispatch` a rollback |
| Deployments               | Read and write | approve or reject the `prod` gate          |
| Environments              | Read           | find the `prod` environment id             |
| Commit statuses, Metadata | Read           | CI state                                   |

The organisation may hold the token for approval before it works. Then, as `claude-ops`:

```sh
gh auth login --with-token < /dev/stdin      # paste the token, then Ctrl-D
gh auth setup-git
gh repo clone BrickDemanuelAgcopra/jeiger ~/jeiger
git -C ~/jeiger config user.name 'JEIGER prod operator'
git -C ~/jeiger config user.email 'brickagcopra@users.noreply.github.com'
```

When the token expires, the owner generates a new one and repeats `gh auth login`.

**The cluster credential** (`infra/ops/prod-operator/observer-access.sh`, idempotent; TASK-108e) applies
`observer-rbac.yaml` — ServiceAccount `kube-system/jeiger-observer` and a Role in `prod` and `staging` that
can `get`/`list`/`watch` pods, `pods/log`, events, services and every workload kind the chart creates —
and writes `~claude-ops/.kube/config` (0600): the API server on `127.0.0.1`, the cluster CA, a bound token
for 90 days, default namespace `prod`. No Secrets, no ConfigMaps, no `exec`/`attach`/`port-forward`, no
writes, nothing in `<env>-data` or `kube-system`, no ClusterRole. It applies RBAC, so the owner runs it
(the local Claude's auto mode refuses cluster applies); `--verify` then prints the `kubectl auth can-i`
matrix, run as `claude-ops` with that file. Renew on the GitHub token's day: a run with under 14 days left
re-mints the token; `--rotate` deletes the ServiceAccount first, which revokes every token minted for it.
