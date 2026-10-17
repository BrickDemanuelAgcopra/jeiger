# Release checklist

P41 · TASK-041b. The list somebody ticks. [`docs/RELEASE.md`](../RELEASE.md) is the
pipeline's reference — what the workflow does and why — and
[ADR-046](../adr/ADR-046-release-pipeline-and-rollback.md) is the reasoning behind
it. This is neither: it is the sequence, in order, with the command on each line
and **what a failure means** beside it, because the thing you need at the moment
something goes wrong is not an explanation.

Copy it into the release issue and tick as you go.

---

## Before you tag

|     | Step                                                                                                                                                            | If it fails                                                                                                                                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ☐   | `git switch main && git pull` — you are releasing what is on `main`, not what is open                                                                           | —                                                                                                                                                                                                                                  |
| ☐   | CI is green on the commit you are about to tag                                                                                                                  | Do not tag. `deploy.yml` does not re-run the suites; the tag assumes they passed.                                                                                                                                                  |
| ☐   | If that commit's `CI` run says "was green on exactly …" (a merge rule 0 skipped, TASK-115), name the pull request run that proved its tree in the release issue | That notice names the PR head and base it trusted. A tag whose tree no run tested is not a release; re-run `CI` on the commit first.                                                                                               |
| ☐   | `pnpm audit --audit-level=high`                                                                                                                                 | A new advisory is a decision, not a formality. Either take the upgrade or add it to `pnpm.auditConfig.ignoreGhsas` **with a reason in the commit message**.                                                                        |
| ☐   | **Every migration in this release is backward-compatible with the release before it**                                                                           | Stop. `helm rollback` runs no migration (the hook is `pre-install,pre-upgrade` only), so a release that cannot honour this **cannot be rolled back**. Ship it behind a flag instead — expand, deploy, contract in a later release. |
| ☐   | Any new capability is behind a flag that defaults **off**                                                                                                       | CLAUDE.md. A capability that ships on cannot be turned off without a deploy, which is the thing a flag exists to avoid.                                                                                                            |
| ☐   | `infra/helm/jeiger/verify.sh` — the rendered chart matches its snapshot                                                                                         | An unexpected diff is a values change nobody reviewed. Read the diff before `--update`.                                                                                                                                            |

**Secrets, only when the release adds a key.** The chart creates no Secret by
design (ADR-045), so a new `secretKeys` entry is a pod stuck in
`CreateContainerConfigError` minutes after Helm reports success.
[`infra/helm/jeiger/docs/SECRETS.md`](../../infra/helm/jeiger/docs/SECRETS.md)
has the recipes; `kubectl -n <env> get secret` is the check.

---

## Tag

|     | Step                                                                          | If it fails                                                                                                                     |
| --- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| ☐   | `git tag -a vX.Y.Z -m '…'` and push it                                        | —                                                                                                                               |
| ☐   | A **prerelease** (`v0.1.0-rc.1`) if this is going to staging only             | A clean `vX.Y.Z` additionally creates a production job that waits for a reviewer. A prerelease never reaches production at all. |
| ☐   | The tag message names the PRD phase or the requirement IDs this release ships | Not enforced. It is what somebody reads in `git tag -n` two months later.                                                       |

---

## Watch it land

|     | Step                                                        | If it fails                                                                                                                                                                                                                          |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ☐   | The `images` job builds all eight                           | The three web images are built **per environment** because `next build` inlines `NEXT_PUBLIC_*`. A green build of the wrong `APP` is possible and has happened — P39 defect 1.                                                       |
| ☐   | The **migration hook** completes before any pod is replaced | `kubectl logs job/jeiger-migrate -c migrate-postgres` / `-c migrate-cassandra` / `-c migrate-search`. A failure here leaves the previous version serving and no new pod created at all — which is the property that makes it a gate. |
| ☐   | The rollout becomes healthy                                 | `--rollback-on-failure` has already put the previous revision back. `kubectl -n <env> describe pod` names the reason; `ImagePullBackOff: unauthorized` is the pull secret, not the image.                                            |
| ☐   | **The smoke gate passes**                                   | `deploy.sh` rolls back on its verdict and then runs the gate **again** against the restored release. Read both runs: a second failure means the environment was already unhealthy.                                                   |
| ☐   | The **seed hook** completed (staging only)                  | `kubectl logs job/jeiger-seed -c seed-staging`. It is `post-install`, so `--wait` does not wait for it and a failure does **not** fail the release — which means nobody finds out unless somebody looks.                             |

---

## After it is live

|     | Step                                                                             | If it fails                                                                                                                                       |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| ☐   | `infra/release/smoke.sh --environment <env> --tag vX.Y.Z --ingress`              | `--ingress` is the half the pipeline skips: it checks the public hostnames and their certificates, which `kubectl port-forward` cannot.           |
| ☐   | Grafana: the SLO panel has **series**, not just a healthy-looking zero           | "An SLO over no series looks exactly like a healthy API nobody is calling" — P40 shipped that bug and it passed 59 checks. Check the denominator. |
| ☐   | No alert is firing that was not firing before                                    | `kubectl -n observability port-forward svc/…-alertmanager 9093`. A new one is this release; see [RUNBOOK-incident.md](RUNBOOK-incident.md).       |
| ☐   | Queue depth is falling, not growing                                              | `JeigerQueueBacklogAge` fires eventually; a human notices sooner. A worker that boots and cannot reach Redis looks healthy and drains nothing.    |
| ☐   | The two `.well-known` documents are non-empty, if this release changed an app id | `smoke.sh` warns rather than fails for an empty one, because that is legitimate — so it is a line here rather than a gate.                        |

**Then roll the flags.** A release that ships a flagged capability is not
finished when it deploys; it is finished when the flag is where you meant it to
be:

```sh
infra/release/flag-rollout.sh --environment staging --flag <key> --to 10
#   …watch the dashboards for as long as the change deserves…
infra/release/flag-rollout.sh --environment staging --flag <key> --to 100
```

The script writes, reads back, and checks both the realised share and one real
user, because `PUT /admin/flags/:key` answering `200` proves none of that: a flag
left `disabled` at 10% is a rollout that is off for everybody and looks perfectly
configured.

**And, if this release changes where something is available**, the same move for
a market (PDD §19 step 2, P57):

```sh
infra/release/pilot-region.sh --environment staging --country CA --show
#   …and --country CA to write it, --off to put it back…
```

Read [`PILOT-REGION.md`](PILOT-REGION.md) **before** the first write, not after.
A `geo_feature_rules` row with `allowed: true` turns its capability into an
**allow-list**, so "enable the pilot" removes that capability from every other
country in the same instant, and a caller whose country the edge did not supply
is refused. The script proves the rule by resolving `can()` for a real person
inside the pilot, outside it, and with no country at all.

**After every staging release, put step 3 back** (PDD §19 step 3, P75). The
seed hook resets `date_events` and `rps_challenge` to `disabled` on each release
(PRD §12 q457), so the Date Events and RPS pilot is off until this runs again:

```sh
export PILOT_DATER_EMAIL=… PILOT_DATER_PASSWORD=…     # dater-primary  (verified by the script)
export PILOT_DATER2_EMAIL=… PILOT_DATER2_PASSWORD=…   # dater-secondary (never verified)
infra/release/pilot-date-events.sh --environment staging
```

It fails if `virtual_goods` is on: coins wait for
[`docs/legal/VIRTUAL-GOODS-SIGNOFF.md`](../legal/VIRTUAL-GOODS-SIGNOFF.md).

**And put Phase 4's wave b back** (P96). The same seed hook resets `gift_this`
with the step-1 flags, so after a release the gift checkout is off until:

```sh
infra/release/phase4-flags.sh --environment staging --show            # where every list stands
infra/release/phase4-flags.sh --environment staging --wave b --enable --smoke-tag vX.Y.Z
```

The first time a phase's flags go on, move each wave `--to 10`, `--to 100`,
then `--enable`, with the dashboards watched between. Which flags are held off,
and why, is PRD §12 q864 for Phase 4 and q1204 for Phase 5.

**Phase 5's flags** (P108) are not reset by the seed hook, so they need no step
after a release — but check where they stand, and move a wave the same way the
first time it goes on in an environment:

```sh
infra/release/phase5-flags.sh --environment staging --show
infra/release/phase5-flags.sh --environment staging --wave a --to 10 --smoke-tag vX.Y.Z
```

Both scripts share `phase-flags.sh`, and both fail a run that finds
`virtual_goods` on.

**When the release adds a fee stream or a region**, it needs no deploy (PDD §19
step 4) — and `fee-stream.sh` proves that rather than assuming it: the resolver
before and after, a control region that must not move, and the Helm revision
and pod restarts unchanged:

```sh
infra/release/fee-stream.sh --environment staging --stream gift_fee --region CA \
  --fee-type pct --value 500 --currency CAD --amount 10000        # --keep to leave it in force
```

---

## Rolling back

The gate does it for you on a failed release. By hand:

```sh
helm rollback jeiger -n <env>                       # to the previous revision
helm history jeiger -n <env>                        # …or pick one
infra/release/smoke.sh --environment <env> --tag <the tag you went back to>
```

**Two things a rollback does not undo**, and both are on you:

- **Migrations.** The hook is `pre-install,pre-upgrade`, so `helm rollback` runs
  none — deliberately, because a down-migration executed automatically during an
  incident is how data is lost. This is why the backward-compatibility line is in
  the pre-flight.
- **Flags and config rows.** They are administrator decisions in a table, not part
  of the release. If the release turned something on, turn it off:
  `flag-rollout.sh --to 0`.

---

## What this checklist cannot do for you

- **Tell you the release is good.** The smoke suite is four minutes of evidence
  that the environment answers. The test suites ran in CI before the tag existed.
- **Approve a production release.** The reviewer is a person, and
  `prevent_self_review` means it is not the person who pushed the tag.
- **Notice a slow regression.** Nothing here would catch a p95 that doubled.
  That is what the burn-rate ladder is for, and it takes hours by design.
