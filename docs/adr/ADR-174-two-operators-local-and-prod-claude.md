# ADR-174 — Two operators: the local Claude writes and merges, a Claude on a production node reviews and releases

- **Status:** **Superseded 2026-10-31 (owner ruling).** The two-operator model and every pre-deploy gate are
  retired: the local Claude commits to `main` and tags `v*`, `deploy.yml` ships straight to prod, and the smoke
  check rolls back. No pull-request review, no required CI run, no staging stage, no `prod` reviewer
  (CLAUDE.md, Workflow; `docs/RELEASE.md`). Previously: Accepted; amended 2026-10-16 (amendment 1, the local
  Claude's read-only cluster identity)
- **Date:** 2026-10-09
- **Task:** TASK-108d
- **Refs:** CLAUDE.md (Workflow; GitHub Actions) · PDD §16, §19 · ADR-046 (release pipeline and rollback),
  ADR-043 (cluster bootstrap) · `docs/RELEASE.md` · `docs/ops/PROD-OPERATOR.md` (new) ·
  `infra/release/environments.sh` · PRD §12 q865 (updated), q1207 (new)

## Context

CLAUDE.md was written for one operator: "Claude is the only developer and its own reviewer", with releases
cut by tag and production held behind "a required reviewer" who is "not the tagger" (q865). The owner runs
a different workflow across their other applications and asked for it here: **one Claude on the owner's
machine changes code, commits, pushes and merges; a second Claude, installed on a production server,
reviews and deploys.** JEIGER is the first of their applications on a three-node cluster (three Contabo VPS
in Japan, `jeiger-1…3`, PRD §12 q1206 for the domain).

Three choices were the owner's, asked on 2026-10-09:

| Question                                        | Answer                                                                                                                      |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Which GitHub identity does the prod Claude use? | **The owner's own account** (`brickagcopra`), not a bot account                                                             |
| Who approves the `prod` gate in `deploy.yml`?   | **The prod Claude**, under that same account                                                                                |
| What does "deployment" mean for it?             | **Tag, monitor, roll back** — it cuts the `v*` tag, watches staging and prod, and rolls back the way `docs/RELEASE.md` says |

## Decision

### 1. Two roles, one repository

|                         | Local Claude (owner's machine)                                | Prod Claude (`jeiger-1`, user `claude-ops`)                                                                                                                    |
| ----------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code, tests, docs       | writes them                                                   | reads them; never edits                                                                                                                                        |
| Branches, commits, push | yes                                                           | never pushes a branch                                                                                                                                          |
| Pull requests           | opens them; **merges after the prod Claude's review comment** | reviews against PRD/PDD and CLAUDE.md, comments a verdict                                                                                                      |
| Release tag `v*`        | never                                                         | creates and pushes it (the one write it makes to git)                                                                                                          |
| `deploy.yml`            | —                                                             | watches it; approves `prod` after staging's smoke passed                                                                                                       |
| Rollback                | —                                                             | `deploy.sh` already rolls back on a failed smoke; otherwise it re-deploys the last good tag with `workflow_dispatch` (`docs/RELEASE.md` — Rollback, "By hand") |
| Data stores, Secrets    | through migrations and sealed secrets in code                 | never touched directly                                                                                                                                         |

The prod Claude's instructions are `docs/ops/PROD-OPERATOR.md`, so they are reviewed like code and the
server holds only a pointer to them.

### 2. One account on both sides of every gate

Because both Claudes act as `brickagcopra`:

- **A pull request cannot be formally approved.** GitHub refuses an approval from the author's own account.
  The prod Claude's review is a **comment** whose first line is `VERDICT: approve` or
  `VERDICT: changes requested`, and `main` cannot require approvals. What it can require is the CI check.
- **The `prod` environment allows self-review.** `environments.sh` sets `prevent_self_review: true` by
  default; `--allow-self-review` is the explicit exception, logged as a warning and required on every run,
  so re-running without it restores the stricter gate.

### 2a. What GitHub enforces, whatever either Claude decides

Two repository rulesets (2026-10-09, kept by the owner): **`main` changes only through a pull request** — no
direct push, no force-push, no deletion, zero required approvals because none can be given — and **`v*` tags
cannot be updated or deleted**, which is `docs/RELEASE.md`'s "a broken release is fixed with a new tag, never
by moving one" as a rule rather than advice. `main` does not yet require the CI check: the first CI run on
GitHub has not yet been seen green, and a required check that cannot pass blocks every merge.

### 3. Least privilege on the node

The prod Claude runs as `claude-ops`: no sudo, no SSH login (sshd's `AllowUsers` names only the admin
user), reached by `sudo -iu claude-ops` from it. Its GitHub credential is a **fine-grained token scoped to
this one repository**, not the owner's `gh` login. Its cluster credential is a **read-only observer
kubeconfig** for `prod` and `staging` — pods, logs, events and workload status, **no Secrets and no
writes** — never `/etc/rancher/k3s/k3s.yaml`, which is cluster-admin, and not the pipeline's deploy role,
which can read Secrets because Helm stores releases in them. It changes the cluster only through
`deploy.yml`, which leaves a record. Claude Code's permission rules deny destructive commands on top of
RBAC, which is the actual boundary.

## Consequences

- **No human approves a production release.** The owner chose this knowing it; the gate that remains is
  the staging smoke suite (`smoke.sh`), which `deploy.yml` runs before `prod` can start, plus the prod
  Claude's own pre-approval checklist in `PROD-OPERATOR.md`. q865's "a required reviewer who is not the
  tagger" is answered by this ADR: not adopted.
- A compromise of `jeiger-1`'s `claude-ops` account is a compromise of the release path. The blast radius
  is bounded by the token's single-repository scope and the read-only kubeconfig; it cannot read Secrets,
  write to the cluster or reach the data namespaces — it can only start a deploy of a tagged release.
- Moving to a bot account later is a configuration change, not a redesign: new token, `environments.sh`
  without `--allow-self-review`, and branch protection that requires one approval.
- The prod Claude is installed **after** bootstrap `01`/`02` (hardening and k3s), and its observer
  kubeconfig after `03-apply-cluster-config.sh` creates the namespaces, because those are what create the
  boundaries it runs inside. The observer Role and its kubeconfig are TASK-108e, written against the real
  cluster.

## Amendment 1 (2026-10-16, TASK-108z): the local Claude reads the cluster

**What changed.** §1 and §3 left every cluster read with the prod Claude; the local Claude reached the
cluster only through paste blocks the owner ran. The investigations of TASK-108r, 108w and 108z made the
owner a relay for read-only commands, so the local Claude now holds **a second read identity**: the
ServiceAccount `kube-system/jeiger-local-reader`, applied by `infra/ops/local-reader/local-reader-access.sh`
(owner, as `brick`, on `jeiger-1`). Every change to the cluster still goes through the owner and the prod
Claude's review, and nothing is applied from a head the prod Claude has not approved.

**It is read-only.** get/list/watch on pods, pod logs, events and workload status in `prod`, `staging`,
`prod-data`, `staging-data`, `observability`, `observability-node` and `kube-system`; nodes, namespaces, and
CronJobs and Jobs cluster-wide; **no port-forward** (see below for why neither Tempo nor Prometheus). The
script's `--verify` runs the can-i matrix **with the written kubeconfig itself** and must end
`OK — every check matched`.

**What it cannot read, and why.**

| Left out                            | Why                                                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Secrets, in every namespace         | the boundary §3 drew for the observer, unchanged                                                                                                       |
| ConfigMaps                          | a value that ought to be a Secret sometimes is not                                                                                                     |
| `pods/exec`, `pods/attach`          | a shell in a pod is every Secret it mounts; `redis-cli`, `nodetool` and `psql` reads stay the owner's                                                  |
| pods outside the seven namespaces   | a pod spec carries literal `env` values, and nothing in `nginx-ingress`, `cert-manager` or another system namespace is needed                          |
| port-forward, to any pod            | a forward reaches every port and path of the pod, not only its query API; a forward to a data store would be a connection with the app's network reach |
| port-forward to Tempo or Prometheus | Tempo's OTLP receivers (4317/4318) accept writes; Prometheus runs with `--web.enable-lifecycle` (`POST /-/quit`), read at the first install            |
| any write verb                      | none is granted                                                                                                                                        |

**"Query APIs are reads" was wrong** (corrected after the #65 review, before any observability pod existed).
A port-forward grants the pod's whole network surface. Tempo's includes trace ingestion, so `tempo-0` was
dropped. Prometheus's includes `POST /-/quit` and `/-/reload` when it runs with `--web.enable-lifecycle`,
which prometheus-operator normally sets for its config-reloader. That flag is read from the container args after
the install. **It was there** (2026-10-16, the first prod install, #67), so the Prometheus grant was removed too
and the local reader has no port-forward. The way back is a small GET-only
query proxy pod in `observability` (the Prometheus query/series/labels paths and the Tempo search/trace
paths only), with the port-forward naming that pod alone.

**Where the token lives, and for how long.** The kubeconfig is written to `~brick/jeiger-local-reader.config`
on `jeiger-1`, copied to the owner's PC (`%USERPROFILE%\.kube\jeiger-local-reader.config`) and deleted from
the node. Unlike the observer's, which stays on `jeiger-1` and talks to `127.0.0.1`, this one sits on a
workstation and reaches the internet-facing API server (`k8s.jeiger.com:6443`, ADR-046 §3), so its token
lives **720 hours (30 days)**, not 90. `--verify` prints the expiry and the renewal day, **the 28th day after
each `--rotate`**, which leaves two days of margin; the date of each rotation is recorded in the task that
ran it.

**Revocation.** `kubectl -n kube-system delete serviceaccount jeiger-local-reader` revokes every token minted
for it at once (bound tokens die with their account); `--rotate` does exactly that before it re-mints. A lost
or exposed PC is answered by that one command, run by the owner as `brick`.

## References

- `docs/ops/PROD-OPERATOR.md` — the prod Claude's role, checklists and host setup.
- `docs/RELEASE.md` — the pipeline both operators drive.
- `infra/release/environments.sh` — `--allow-self-review`.
- `infra/ops/local-reader/` — amendment 1's ServiceAccount, RBAC and `local-reader-access.sh`.
