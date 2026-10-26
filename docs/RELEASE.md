# Releasing JEIGER

P39 · TASK-039 · PDD §16 CI/CD · ADR-046

A release is a signed git tag. Everything else — building images, publishing
them, installing the chart, proving the environment works, and taking it back
out when it does not — happens without anybody typing a `helm` command.

```sh
git tag -s v0.1.0 -m 'Phase 1'
git push origin v0.1.0
```

That, and one click by a different person, is the whole procedure: **a tag goes
straight to production** (owner, 2026-10-25; ADR-046 "Staging off the release
path"). Staging is not on the way; it is one dispatch away when wanted
([below](#staging-is-a-dispatch)).

---

**Doing a release right now?** [`docs/ops/CHECKLIST-release.md`](ops/CHECKLIST-release.md)
is the list to tick; this document is why it says what it says. If something is
already on fire, [`docs/ops/RUNBOOK-incident.md`](ops/RUNBOOK-incident.md).

## The pipeline

`.github/workflows/deploy.yml`, on any `v*` tag:

| Job              | What it does                                                                                                                                | Gate                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `release`        | Requires a green full CI run on the tag's commit, validates the tag, decides whether it is a prerelease, and computes the image matrix      | No green `schedule`/`workflow_dispatch` run of `ci.yml` on the commit (TASK-148), or a tag that is not `vMAJOR.MINOR.PATCH[-prerelease]`, fails here |
| `images`         | Builds and pushes every image to GHCR with an SBOM and a signed provenance attestation                                                      | —                                                                                                                                                    |
| `deploy-staging` | `infra/release/deploy.sh --environment staging` — **skipped on a tag push** since 2026-10-25; runs on a dispatch with `environment=staging` | Dispatch only                                                                                                                                        |
| `deploy-prod`    | The same script against `prod`                                                                                                              | **Required reviewer**, and only for a full release                                                                                                   |
| `notify`         | One message per release, whatever happened                                                                                                  | —                                                                                                                                                    |

### Before you tag: a full CI run on that commit

Since TASK-148 (ADR-046 §6) a pull request runs Playwright on Chromium only and a
push to `main` skips the integration suite, so the only run that proves a
commit whole is the nightly one (01:30 UTC) or one you dispatch:

```sh
infra/release/full-run.sh --sha "$(git rev-parse HEAD)" --repo BrickDemanuelAgcopra/jeiger
# none yet? dispatch one on a ref whose head IS that commit, then wait for it:
gh workflow run ci.yml --ref main
```

`workflow_dispatch` runs the ref's head, so if `main` has moved past the commit
you mean to tag, push a branch at it and dispatch on that branch. A tag push
without a green full run on its exact commit fails in `release` before anything
is built; a redeploy or rollback by hand (`deploy.yml`'s dispatch) does not ask.

### Staging is a dispatch

On a tag push, `release` sets `deploy_staging=false` and `deploy_prod=true`, the
image matrix builds the `prod` web images only, `deploy-staging` is `skipped`
and `deploy-prod` waits for nothing but its reviewer. The full-run gate above,
the reviewer, the prod smoke and its automatic rollback are all unchanged.

To put a tag on staging — a rehearsal, a release candidate — dispatch it:

```sh
gh workflow run deploy.yml -f tag=v0.1.0-rc.1 -f environment=staging
```

### Prereleases never reach production

`v0.1.0-rc.1` pushed as a tag **stops in `release`** with that instruction:
production is the only thing a push deploys, and a release candidate is by
definition not production. A pending approval that nobody should ever click is
an approval that somebody eventually clicks. The rule is enforced twice: in the
workflow (a dispatch with `environment=prod` refuses a prerelease too), and by
the cluster — GitHub issues the `…:environment:prod` identity only to a job that
named the `prod` environment, and that job cannot start until it is approved.

### The images, and why three of them are built twice

Five images — `api-core`, `api-worker`, `notification-worker`, `indexer`,
`colyseus` — read their whole configuration from the cluster at boot. One
artefact is built and the **same** artefact is promoted from staging to
production, which is what makes "we tested exactly this" a true sentence.

The three Next.js images are not like that. `next build` inlines every
`NEXT_PUBLIC_*` value into the client bundle, so an image built for staging
serves a browser bundle that talks to staging **wherever it runs**. They are
therefore built once per environment and their tags say so:

```
ghcr.io/brickdemanuelagcopra/api-core:v0.1.0              # one artefact, both environments
ghcr.io/brickdemanuelagcopra/web-consumer:v0.1.0-staging  # two artefacts, and they differ
ghcr.io/brickdemanuelagcopra/web-consumer:v0.1.0-prod
```

Nothing hard-codes that suffix twice: `infra/helm/jeiger`'s `jeiger.image`
helper appends it for a `kind: web` deployable, `infra/release/image-refs.sh`
asks the chart what the reference will be, and the build pushes exactly that.
PRD §12 question 196 is the record of the trade-off, and the way to remove it
is to move those four values to runtime in `apps/web` — a change for whoever
owns the web app, not for the pipeline.

Every image also gets a second, immutable tag naming the commit
(`:sha-0123456789ab`), which is what an incident uses to ask "which commit is
actually running" without trusting that a tag was never moved.

### Re-running is safe

A release tag is immutable. The `images` job checks whether each reference is
already published and skips the build if it is, so re-running a failed release
costs nothing — and a re-run can never replace an artefact that has already
been through an approval.

**A broken release is fixed with a new tag, never by moving one.** Moving a tag
leaves the old image published under it, produces a provenance attestation that
disagrees with the repository, and makes `:sha-…` the only honest record left.

---

## The gate

`infra/release/smoke.sh` runs after every `helm upgrade`, in CI and by hand:

```sh
infra/release/smoke.sh --environment staging --tag v0.1.0-rc.1
```

1. **The rollout, at the expected tag.** Every Deployment the chart owns is
   fully rolled out _and_ its containers run this release's image tag. A smoke
   suite that quietly passes against the previous release's pods is worse than
   none. The check **waits up to `SMOKE_ROLLOUT_WAIT` seconds (120 by default)**
   for every Deployment to settle, because an autoscaler may add a pod while
   the smoke runs (TASK-126). v0.7.2's staging smoke (deploy run 39461871552,
   attempt 2) failed a healthy release that way: KEDA scaled
   notification-worker 2 → 3 on start-up CPU, the third pod was still pulling
   its image, the one-shot check read "desired 3, updated 3, ready 2", and
   `deploy.sh` rolled back. After the wait, a Deployment that is still settling
   passes only when **every pod is on this release's template** (`updated` and
   pods equal `desired`) **and ready and available reach its HPA's
   `minReplicas`**, read from `kubectl get hpa`. A Deployment no HPA scales
   gets the strict rule. The image checks are unchanged.
2. `/health/live`, then `/health/ready` — the one that matters, because the API
   deliberately boots with a store unreachable and readiness is the only thing
   that notices.
3. `POST /auth/login` (PostgreSQL, the blind index, the mounted PII key),
   `GET /me/can` (the whole PDD §6 pipeline), `GET /feed/masonry`,
   `GET /flags/evaluate` (booleans only — a leak of targeting rules fails the
   release), `GET /admin/flags` with an internal role.
4. `/api/health` on each web surface.
5. With `--ingress`: every Ingress host answers over TLS **with a certificate
   that verifies**. No `-k`. On a **first install** `deploy.sh` adds
   `--tls-wait 300`: a host that sends nothing is retried every 15 s for up to
   5 minutes, one line per attempt, then fails. A first install's Ingresses are
   new, and cert-manager can issue their Certificates after the pods are Ready.
   Prod's first install (v0.6.0, deploy run 38925381600) failed exactly this
   way: smoke 26/1, jeiger.com `unrecognized name`, because web-consumer-tls
   (DNS-01) was issued about a minute after smoke ran. The re-run passed 27/0.
   The check polls the hosts, not the Certificates, because the deploy identity
   cannot read `cert-manager.io` objects, and the wait does not widen that. An
   upgrade does not wait: its certificates already exist.

It reaches the application through `kubectl port-forward` rather than public
DNS, so it works before a hostname exists and from a runner with no route to
the ingress.

**It does not skip anything quietly.** Missing smoke credentials are a failure,
not a skip, unless `SMOKE_ALLOW_ANONYMOUS=true` is set on purpose.

---

## Rollback

### Automatic

Two different failures, two different answers, and `deploy.sh` handles both:

- **The rollout never became healthy** — crash-loops, a probe that never
  passes, a failed migration hook. Helm's own `--rollback-on-failure` puts the
  previous revision back before it ever reports success.
- **The rollout was healthy and the application is wrong** — every pod ready,
  every probe green, and login returns 500. Helm is finished and content by
  then. This is what the smoke suite is for: `deploy.sh` rolls back on its
  verdict, then **runs the smoke suite again against the restored release**,
  because "we rolled back" is a claim until something checks it.

A first install is the one case with nowhere to go back to. The script says so
and leaves the failed release in place rather than uninstalling a namespace's
worth of objects on its own judgement.

### By hand

```sh
helm history jeiger -n prod                       # what is there, and what was
helm rollback jeiger <revision> -n prod --wait
infra/release/smoke.sh --environment prod --tag <the restored tag>
```

or re-deploy a known-good tag through the pipeline, which is usually better
because it leaves a record:

```
Actions → Deploy → Run workflow → tag: v0.1.0, environment: prod
```

(That still needs the production approval. It is a deployment.)

### The rule that makes rollback possible

**A migration must be backward-compatible with the release before it.**

The chart's migration hook is `pre-install,pre-upgrade` only, so `helm rollback`
runs **no** migration — deliberately: a down-migration executed automatically
during an incident is how data is lost. The consequence is a discipline rather
than a mechanism:

- expand in release _N_ (add the column, write both, read either);
- deploy;
- contract in release _N+1_ or later (drop the old column) — and only once
  _N−1_ can no longer be rolled back to.

A change that cannot honour that cannot be rolled back. Ship it behind a
feature flag instead, which is what CLAUDE.md means by "new capabilities ship
behind flags defaulting off".

---

## Hotfixes

A hotfix is a normal release with a shorter path to the tag, not a different
pipeline. There is no "skip staging" switch, on purpose: the ten minutes it
takes is the only evidence anybody will have.

```sh
git switch --detach v0.1.0            # the release that is live
git cherry-pick <the fix>             # or commit it here
git switch -c hotfix/0.1.1
git tag -s v0.1.1-rc.1 && git push origin v0.1.1-rc.1   # staging proves it
git tag -s v0.1.1     && git push origin v0.1.1         # then production
```

Then merge `hotfix/0.1.1` back into `main`. A fix that lives only on a tag is a
fix the next release removes.

If production is broken **right now**, roll back first and fix afterwards:
re-deploying the previous tag takes minutes and needs no build.

---

## One-time setup

None of this is automatic, and all of it is checked in.

### 1. The cluster trusts the pipeline

```sh
# On a k3s server node, after 03-apply-cluster-config.sh and 04-install-addons.sh
CI_GITHUB_REPOSITORY=<owner>/<repo> sudo -E infra/k8s/bootstrap/07-ci-access.sh
infra/k8s/bootstrap/07-ci-access.sh --verify     # the can-i matrix
```

That installs the API server's JWT authenticator (GitHub as the issuer, pinned
to this repository, this owner's numeric id, `deploy.yml`, and a job that named
an Environment) and the two RoleBindings — one per environment, each reaching
one namespace's workloads and nothing else.

### 2. Three repository variables

None is a secret. Making them secrets would only hide them from review.

```sh
gh variable set KUBE_API_SERVER    --body 'https://<the --tls-san name>:6443'
gh variable set KUBE_OIDC_AUDIENCE --body 'jeiger-k8s'
gh variable set KUBE_CA_CERT       --body "$(sudo base64 -w0 /var/lib/rancher/k3s/server/tls/server-ca.crt)"
```

Optional, and also not secrets: Stripe's publishable keys (TASK-191, PRD §12
q475). `web-build-args.sh` bakes one into `web-consumer` and `web-business`
for its environment, refuses anything not shaped `pk_test_…`/`pk_live_…`, and
omits it when unset, in which case those images say payments are not available.
They are repository variables, not environment ones, because the job that
resolves the build matrix declares no environment. A web image is built at
the tag, so set the variable **before** tagging:

```sh
gh variable set STRIPE_PUBLISHABLE_KEY_PROD      # paste the pk_… at the prompt
gh variable set STRIPE_PUBLISHABLE_KEY_STAGING
```

### 3. The environments and the approval

```sh
infra/release/environments.sh --reviewers <user>            # or org/team
infra/release/environments.sh --show                        # what is set now
```

`staging` gets no reviewers and no wait. `prod` gets required reviewers, a wait
timer, self-review prevented, and a policy that admits **tags only** — without
which a `workflow_dispatch` from a branch could produce a production deployment
of code that never had a release.

This is deliberately not run by CI: a workflow that could grant itself its own
approvers is not an approval gate.

**This repository runs it with `--allow-self-review`** (ADR-174, PRD §12
q1207): the production operator Claude on `jeiger-1` acts as the owner's own
account, pushes the tag and approves `prod`, which GitHub refuses while
self-review is prevented. What it checks before approving is
[`docs/ops/PROD-OPERATOR.md`](ops/PROD-OPERATOR.md) §2.

```sh
infra/release/environments.sh --reviewers brickagcopra --allow-self-review
```

### 4. Smoke credentials, per environment

Two accounts that exist in that environment — one ordinary consumer, one
holding an internal role — as **environment** secrets:

```
SMOKE_USER_EMAIL / SMOKE_USER_PASSWORD
SMOKE_ADMIN_EMAIL / SMOKE_ADMIN_PASSWORD
SMOKE_ADMIN_TOTP_SECRET            # prod: the admin's authenticator secret (below)
```

**In staging, the seed creates them** (P41a). `STAGING_ACCOUNTS` in
`packages/contracts` names the two keys — `consumer-primary` and
`role-super_admin` — so the gate and the seed cannot disagree about which
accounts they are, and their addresses are fixed:

```
SMOKE_USER_EMAIL   staging-consumer@example.test
SMOKE_ADMIN_EMAIL  staging-super_admin@example.test
```

The passwords are derived from `STAGING_SEED_SECRET`, so the same secret
reproduces them on every run and you set them once:

```sh
STAGING_SEED_SECRET=<the sealed value> \
  pnpm --filter api db:seed:staging --print-credentials
```

`infra/helm/jeiger/docs/SECRETS.md` has the recipe for the secret itself. On a
server node, `sudo infra/k8s/bootstrap/seal-app-secrets.sh staging --print-smoke`
prints the same four values from the live seed secret, to a terminal only; that is
how the `staging` Environment's four `SMOKE_*` secrets were set (2026-10-18, PRD §12
q204).

**In production, they are signed up by hand** — PRD §12 question 204. The seed
refuses to run there three separate ways, deliberately, because it creates a Super
Admin whose password is derivable. The sign-up page is
`https://jeiger.com/register` (nothing on the home page links to it yet). The
consumer account holds no role; the admin account gets `readonly_auditor`, not
`super_admin` (prod operator ruling, 2026-10-18), granted through the console by
the owner's own Super Admin. A new production database has none, so first the owner
signs up a personal account at the same page, enrols a TOTP factor on it through
the API's two calls (below) while it still holds no role, and only then runs
`identity:bootstrap-super-admin` on that email (PRD §12 q1226). The order matters:
the admin console turns away staff who have no second factor and has no screen to
enrol one, so the Super Admin must already hold a factor when it is created — never on a smoke
account, whose credentials live in GitHub secrets: the command is refused once it
has run, so whoever it names stays the first Super Admin. The two are the only roles holding
`permission.flag.read`, which `GET /admin/flags` asks, and this account's password
and second factor both live in GitHub secrets, so it must not be able to change
anything. Until production's two accounts exist, a production release runs
the negative variants.

**The admin's second factor.** `security.mfa_required_for_internal_roles` is true
in production and stays true (prod operator ruling R3, 2026-10-17; PRD §12 q211),
so the admin account's `POST /auth/login` answers a challenge rather than a
session. `smoke.sh` completes it: it computes the current code from
`SMOKE_ADMIN_TOTP_SECRET` and answers `POST /auth/mfa/verify` with
`{mfaToken, method: "totp", code}`, with the server's parameters (SHA1, 6 digits,
30 s). The secret is the base32 string `POST /api/v1/me/mfa/totp` returns once
(spaces and case do not matter). **There is no enrolment screen**: the web settings
page only shows whether a factor is on, so enrolment is the API's two steps — that
call, then `POST /api/v1/me/mfa/totp/confirm` with a current code — made while the
account still holds no internal role, so its login still returns a session. The
secret is an **environment secret on `prod`** (`SMOKE_ADMIN_TOTP_SECRET`), added by
the owner when the admin smoke account enrols, and it is read from the
environment inside `python3`, never put on a command line or printed. A challenge
with no secret set is a smoke **failure**, not a skip. A code is accepted once per
30-second step, so a run that starts in the same step as the previous one waits
for the next step and answers once more. The staging seed still writes
`security.mfa_required_for_internal_roles = false`, so staging's admin gets a
session directly and needs no secret. The consumer account must still have no
second factor.

Without them the deploy fails. To run the negative variants instead — a 401
from an unknown account still proves PostgreSQL, the blind index and the Argon2
path — set the repository variable `SMOKE_ALLOW_ANONYMOUS=true`, deliberately
and visibly. A **first** install of a brand-new environment needs it even in
staging: the seed hook is `post-install`, so `--wait` does not wait for it and
the gate can reach `POST /auth/login` a few seconds early (PRD §12 question 214).

### 5. Pulling from GHCR

The published packages are private, so each namespace needs an image-pull
secret and `global.imagePullSecrets` must name it. The recipe is in
`infra/helm/jeiger/docs/SECRETS.md`.

### 6. Optional: where results are announced

```sh
gh secret set DEPLOY_WEBHOOK_URL --body 'https://hooks.…'
```

Any receiver that accepts a JSON `POST` with a `text` field. Without it the
pipeline writes the same summary to the run and succeeds — a webhook that is
down must not fail a release that worked.

---

## Finishing a rollout

A release that ships a flagged capability is not finished when it deploys. PDD
§19 step 1 walks `masonry_home_v2` "10% → 100%", and there is a third step that
sentence does not name:

```sh
infra/release/flag-rollout.sh --environment staging --flag <key> --to 10
infra/release/flag-rollout.sh --environment staging --flag <key> --to 100
infra/release/flag-rollout.sh --environment staging --flag <key> --enable
```

**`rollout 100` is not `enabled`.** `evaluateFlag` resolves a rollout as
`userId !== undefined && isInRollout(...)`, so an anonymous caller is refused at
every percentage — and for a flag over a signed-out landing page that means the
page is a 403 for every visitor who is not logged in, while every signed-in check
reports the rollout complete. The script warns at `--to 100`; PRD §12 question
215 has the detail.

### From a workstation, through a tunnel (`--api-url`)

`flag-rollout.sh` needs `node` and the built `@jeiger/contracts` (it computes the
expected share with the shipped `isInRollout`), and no cluster node has Node. So on
the real staging cluster the pilot and flag scripts run from a workstation, reaching
`api-core` through a port-forward that brick opens on jeiger-1 (prod operator ruling
R5, 2026-10-17):

```sh
# jeiger-1, as brick: the forward listens on the node's loopback only
sudo k3s kubectl -n staging port-forward --address 127.0.0.1 svc/api-core 13001:3001
# the workstation: a tunnel bound to its own loopback
ssh -N -L 127.0.0.1:13001:127.0.0.1:13001 brick@84.247.158.100
# then, with the SMOKE_ADMIN_* / PILOT_* / SMOKE_USER_* variables exported
infra/release/pilot-date-events.sh --environment staging --api-url http://127.0.0.1:13001
infra/release/phase4-flags.sh --environment staging --api-url http://127.0.0.1:13001 \
  --wave b --enable --smoke-tag v0.6.0      # needs SMOKE_COMMAND, below
```

In this mode the scripts run no `kubectl`. `--api-url` must be
`http://127.0.0.1:<port>`, and **production is refused** until prod has an admin path
(R2's bootstrap command, R3's TOTP smoke step). `phase-flags.sh` cannot run
`smoke.sh` between steps without kubectl, so `--smoke-tag` also needs `SMOKE_COMMAND`:
a command that runs `smoke.sh` where kubectl is (an `ssh` to jeiger-1) and whose exit
status is the gate. `apps/api/test/infra/api-url-mode.test.ts` holds all of it.

---

## Rehearsing it without a VPS

`infra/release/local/` brings up a single-node k3s in Docker, aliases the
`infra/local` compose stack in as the data plane, and runs the real chart
through a release, a failed release and a rollback:

```sh
infra/release/local/rehearse.sh          # the whole sequence
infra/release/local/rehearse.sh --down   # and clean up after it
```

Its README lists the deviations from a real cluster, which are the reason it is
a rehearsal and not a test of production.

---

## What this pipeline cannot do for you

- **It cannot make a bad migration reversible.** See the rule above.
- **It cannot approve a release.** The production reviewer is a person, and
  `prevent_self_review` means it is not the person who pushed the tag.
- **It cannot tell you the release is good** — only that the environment
  answers. The smoke suite is four minutes of evidence, not a test suite. The
  test suites ran in `ci.yml` before the tag existed.
