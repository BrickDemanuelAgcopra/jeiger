# ADR-046 — A tag is the release: per-environment web images, OIDC instead of a stored kubeconfig, and a rollback the gate decides

- **Status:** Accepted · amended 2026-10-22 by TASK-148 (§6: where CI runs, what
  runs when, and the full run a tag needs)
- **Date:** 2026-09-12
- **Task:** P39 · TASK-039
- **Refs:** PDD §16 (CI/CD) · CLAUDE.md (GitHub Actions, Docker, Kubernetes,
  Security & infrastructure) · ADR-043 (the cluster) · ADR-044 (the stores) ·
  ADR-045 (the chart this installs) · PRD §12 questions 196, 201–204 ·
  `.github/workflows/deploy.yml`, `infra/release/`,
  `infra/k8s/bootstrap/07-ci-access.sh`, `docs/RELEASE.md`

## Context

P38 left a chart that installs correctly and is only ever installed by hand.
`ci.yml` builds every image and pushes none. PDD §16 asks for "GitHub Actions →
build, test, image push → Helm rolling deploy", and the prompt adds the parts a
deploy needs to be safe rather than merely automatic: an approval before
production, a smoke suite, and a way back.

Four decisions were not obvious, and each is one somebody will want the reason
for later.

---

## 1. The three web images are built per environment; the other five are promoted

**Decision.** `api-core`, `api-worker`, `notification-worker`, `indexer` and
`colyseus` are built **once** and the same artefact is installed in staging and
then in production. `web-consumer`, `web-business` and `web-admin` are built
**twice**, and their tags carry `-staging` / `-prod`.

`next build` inlines every `NEXT_PUBLIC_*` value into the client bundle. A web
image promoted from staging to production would therefore serve production
visitors a bundle that calls `api.staging.jeiger.com` — not a configuration
mistake anybody could see in a manifest, because the server half of the same
pod would be configured correctly. PRD §12 question 196 recorded this when P38
found it; the working answer it wrote down is what this implements.

**The suffix is derived twice from one place, not written twice.**
`jeiger.image` in `infra/helm/jeiger/templates/_helpers.tpl` appends `-<env>`
for a `kind: web` deployable, and `infra/release/image-refs.sh` asks the
_chart_ what reference a release will pull and pushes exactly that. So the
pipeline cannot push to one tag and deploy from another — the failure that
would otherwise appear minutes later as `ImagePullBackOff` on a tag nobody
wrote down. `apps/api/test/infra/dockerfiles.test.ts` derives `perEnvironment`
from the Dockerfile in both directions, so a fourth Next.js image cannot be
added without the flag and a runtime-configured image cannot acquire it.

**Rejected: tag everything per environment.** It would make the rule uniform
and destroy the property that matters — that what production runs is bit-for-bit
what staging tested.

**Still open (PRD §12 q196):** moving those four values to runtime in
`apps/web`, which costs one request on first paint and buys one image per
release. That is an `apps/web` change.

---

## 2. The pipeline authenticates with an OIDC token, and no cluster credential exists anywhere

**Decision.** `deploy.yml` requests a GitHub OIDC token and builds a kubeconfig
from it (`infra/release/kubeconfig.sh`). The cluster validates it directly with
an `AuthenticationConfiguration`
(`infra/k8s/bootstrap/manifests/41-authentication-config.yaml.tmpl`). There is
no kubeconfig, ServiceAccount token or certificate in any repository secret.

A stored ServiceAccount token works on the first day and then sits there: it
does not expire, nothing rotates it, and anybody with write access to the
repository can exfiltrate it by editing a workflow. An OIDC token is minted per
run, expires in minutes, and carries a subject the cluster can be specific
about.

**Amended 2026-10-13 (TASK-096b).** "Expires in minutes" cuts both ways: the
kubeconfig used to hold one token, and `v0.6.0-rc.3`'s token expired about
8.5 minutes into a 15-minute `helm upgrade`, so Helm's cleanup — the step a
production rollback depends on — failed unauthenticated. The kubeconfig now
names `infra/release/oidc-credential.sh` as a client-go **exec credential
plugin**: it mints a fresh token for the same run and audience whenever the
last one is a minute from expiry. Nothing below changes — every token is still
this run's, this job's and this environment's.

That specificity is the real argument. The authenticator requires **all** of:

- `iss` is GitHub's;
- `repository` is this one, and `repository_owner_id` is this owner's **numeric
  id** — account names are reusable, so a deleted owner's name plus a
  same-named repository would otherwise mint an identical `sub`;
- `job_workflow_ref` starts with `<repo>/.github/workflows/deploy.yml@` — so
  one file, not every workflow that might later ask for `id-token: write`;
- `sub` starts with `repo:<repo>:environment:` — a job that named no GitHub
  Environment has had no approval attached to it and gets no identity at all.

The username is `github:repo:<owner>/<repo>:environment:<name>`, and
`40-ci-access-namespace.yaml.tmpl` binds one Role per environment. **The
production approval is therefore not only a button**: GitHub issues the `prod`
identity only to a job a required reviewer released, so an unapproved job
reaching for production authenticates as `staging` and is refused by RBAC.

`07-ci-access.sh --verify` proves the authorisation half with
`kubectl auth can-i --as=…` — including the checks that must answer **no**:
the other environment's namespace, any Secret in `<env>-data`, cluster-wide
secret listing, nodes, ClusterRoleBindings, and deleting a StatefulSet or a
CNPG `Cluster` in the data namespace.

**On Secrets in the release namespace.** The Role includes them, because Helm
stores a release as a Secret and a deployer that cannot write one cannot
deploy. It gives nothing away: anybody who can create a Deployment in a
namespace can already read every Secret in it, by mounting one. The boundary
that works is the namespace, and that is where it is drawn.

---

## 3. The Kubernetes API is reachable from the internet, deliberately

**Decision.** Port 6443 is open. CLAUDE.md's "VPS UFW: only 80/443 open" is
amended, in CLAUDE.md itself rather than in a firewall listing nobody reads.

GitHub-hosted runners have no stable egress addresses: `api.github.com/meta`
lists **6 980** CIDRs under `actions` and rewrites them regularly. A UFW rule
per CIDR is not an allow-list, it is a nightly job maintaining seven thousand
firewall rules — and the moment it lags, releases fail with a timeout that
looks like a broken cluster.

The alternative considered and rejected was **TLS passthrough on 443** through
the existing NGINX ingress, which would have kept the "only 80/443" sentence
literally true. It fails on a detail: enabling passthrough moves _all_ HTTPS
through the stream module, and the client IP the API sees afterwards depends on
an internal PROXY-protocol hop this project cannot test before P41. JEIGER's
rate limits and audit trail both key on that address, so a silent change to it
is a worse outcome than an open port. The exposure is identical either way.

What defends the endpoint is what defends every managed Kubernetes public
endpoint: anonymous authentication off, the authenticator in §2, RBAC that
reaches one namespace, and a pinned k3s.

**Still open (PRD §12 q201):** a self-hosted runner inside the cluster, or a
WireGuard path from the runner, removes the exposure entirely. Both bring an
operational surface of their own; P109 (production hardening) owns the choice.

---

## 4. Two failures, two mechanisms — and the gate decides the second

**Decision.** `infra/release/deploy.sh` runs
`helm upgrade --install --wait --rollback-on-failure`, and then runs
`infra/release/smoke.sh` and rolls back on **its** verdict.

- _The rollout never became healthy_ — crash-loops, a probe that never passes,
  a failed migration hook. Helm knows before it reports success, and
  `--rollback-on-failure` (Helm 3's `--atomic`) is the right answer.
- _The rollout was healthy and the application is wrong_ — every pod ready,
  every probe green, and login returns 500 because a migration landed that the
  code does not match. Helm is finished and content. Nothing it offers helps,
  and this is where most bad releases actually live.

After a rollback the suite runs **again**, against the restored release. "We
rolled back" is a claim until something checks it.

A first install is the one case with nowhere to return to: the script says so
and leaves the failed release for diagnosis rather than uninstalling a
namespace's objects on its own judgement.

**The rule this creates.** `helm rollback` runs no migration — the chart's hook
is `pre-install,pre-upgrade` only, deliberately, because a down-migration run
automatically during an incident is how data is lost. So **a migration must be
backward-compatible with the release before it**: expand, deploy, contract
later. `docs/RELEASE.md` states it where somebody will read it.

**Prereleases are staging-only.** `v0.1.0-rc.1` creates no production job at
all. A release candidate is by definition not production, and a pending
approval nobody should ever click is an approval somebody eventually clicks.

---

## 5. The logic is scripts; the workflow is wiring

Every step of `deploy.yml` calls something in `infra/release/` that a human can
run with the same arguments. A rollback is what somebody needs at three in the
morning, and "open the Actions tab and read the YAML to work out what it would
have run" is not a procedure. It also made this task verifiable:
`infra/release/local/rehearse.sh` drives the real chart through a working
release, a failed release and a rollback on a single-node k3s with the
`infra/local` compose stack aliased in — no VPS, no DNS, no registry.

---

## 6. Amendment (TASK-148, 2026-10-22): a self-hosted CI pool, and the full run a tag needs

**Why.** ~47.8k Linux minutes in seven days and a ~$300 Actions charge (owner,
2026-10-22), Playwright 60% of it — WebKit alone 242 of one full pull request
run's 573 job-minutes (run 39804551137).

**Where CI runs.** Every `ci.yml` job runs on the self-hosted `jeiger-ci` pool:
one Contabo VPS (`infra/ci-runner/`), a fresh runner container per job, each
with its own Docker daemon, so two jobs' stacks never meet. The repository
variable `CI_RUNNER=hosted` sends every job back to GitHub's `ubuntu-24.04` for
when the box is down. **`deploy.yml` and `operand-images.yml` stay on GitHub's
runners**: they hold a registry write token and the cluster's OIDC trust (§2),
and the CI box holds neither — no production secret, no kubeconfig, no OIDC
trust, no route to the cluster. A compromise of the CI box is a compromise of
CI's own results, not of a release; the full-run gate below is what turns those
results into a release decision, and it runs on a hosted runner.

**What runs when** (the `changes` job decides; the `CI` gate reads its answer,
so a leg an event does not schedule is not a leg, and a skip inside a leg that
ran still fails it):

| Event                      | Runs                                                                                               |
| -------------------------- | -------------------------------------------------------------------------------------------------- |
| pull request               | quality, audit, helm, every API part + coverage, images, **Playwright Chromium** (the PR's suites) |
| push to `main`             | quality, audit, helm, the API unit parts and app boots, **Playwright WebKit** (every suite)        |
| a tested merge to `main`   | **Playwright WebKit** (every suite) only                                                           |
| nightly, workflow_dispatch | everything: every suite on both engines, every API part with the coverage floor, images            |

This amends TASK-108h, which ran both engines on every pull request, and
TASK-115's option A, which ran nothing on a push to `main` whose tree a pull
request run had proved (a merge whose parents are exactly the `main` that run
was green on and the pull request's head, read from the `ci/tested-base`
status the `CI` gate writes). That merge still runs nothing the pull request
ran — but WebKit now first runs on `main`, so it runs WebKit.

**A tag needs a full run.** Neither a pull request run nor a push run proves a
commit whole any more. `deploy.yml`'s `release` job therefore runs
`infra/release/full-run.sh` first, on a tag push: a `schedule` or
`workflow_dispatch` run of `ci.yml`, concluded `success`, on exactly the tag's
commit — or the release stops before anything is built. A dispatch of
`deploy.yml` (a redeploy or a rollback) does not ask: it re-runs a tag that
passed when it was pushed, and a rollback to a tag older than the gate must not
be refused by it. The prod operator additionally declines to tag without one.

---

## Consequences

- A release is `git push origin v…`. Nothing else is typed.
- GHCR holds two artefacts per web image per release and one of everything
  else, each with a BuildKit SBOM and a Sigstore-signed provenance attestation
  (`gh attestation verify` works against them).
- The production gate is configured by `infra/release/environments.sh` — in
  version control, re-appliable, and `--show` says whether reality still
  matches. It is deliberately not run by CI: a workflow that could grant itself
  its own approvers is not an approval gate.
- 6443 is open on the VPS, with the reasoning above and an open question
  against it.
- `ci.yml` gained `build-args`, which it had never passed: `web-business` and
  `web-admin` were both being built as `apps/web`, and three green builds of
  the same image looked exactly like three green builds.

## Staging off the release path (owner, 2026-10-25)

**Staging removed from the release path by the owner, 2026-10-25.** A tag push
now deploys production only: `release` resolves `deploy_staging=false` and
`deploy_prod=true` for a full release, the image matrix builds `--prod` only,
`deploy-staging` is `skipped`, and `deploy-prod` (which still lists it in
`needs`, accepting `skipped`) waits for its required reviewer alone. A
prerelease tag push stops in `release`, since it has nowhere to go. Unchanged:
the full-run.sh gate (a green full `ci.yml` run on the exact commit), the `prod`
reviewer, the production smoke and its automatic `helm rollback`, and staging
as a `workflow_dispatch` with `environment=staging`. What this gives up is the
same tag having been installed and smoke-tested on staging before the reviewer
is asked; the reviewer now approves a tag whose only proof is CI and, after the
click, the production smoke.
