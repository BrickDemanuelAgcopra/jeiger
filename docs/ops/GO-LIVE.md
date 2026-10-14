# Go-live checklist — the first production release

P96 · TASK-096. The implementation plan's "go-live checklist executed (hardening completed in P109)".
[`CHECKLIST-release.md`](CHECKLIST-release.md) is the list for **every** release; this is the list for the
**first one that reaches production**, which is everything that list assumes already exists.

Each line says **where it stands** and **who owns what is left**:

- **Done (staging)**: executed against the local k3s staging rehearsal at `v0.4.0`. The evidence is
  [`infra/release/evidence/p96-staging-release.txt`](../../infra/release/evidence/p96-staging-release.txt).
- **TASK-096b**: needs production itself to exist. That task is the production release and its 24-hour
  watch. It is blocked on the items marked here and recorded as PRD §12 q865.
- **TASK-109**: production hardening. It is out of scope for a release, and the plan says so.

`v0.4.0` has **not** been pushed, published or deployed anywhere but the rehearsal.

**P108 · TASK-108.** `v0.5.0` (Phase 5) replaced it on the rehearsal: revision 14, smoke 25/25, with the
Phase-5 flags moved by `phase5-flags.sh` (PRD §12 q1204). Evidence:
[`infra/release/evidence/p108-staging-release.txt`](../../infra/release/evidence/p108-staging-release.txt).
Its production release is **TASK-108b** (q1205), which waits on everything below that names TASK-096b: the
first release to reach production will be whichever tag is current when TASK-096b's blockers clear, so
every TASK-096b line here is TASK-108b's too. `v0.5.0` is local and unpushed, like `v0.4.0`.

---

## 1. What production needs to exist first

| Status        | Item                                                                                                                | Reference                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **TASK-096b** | A GitHub remote. This repository has none, so `deploy.yml` has never run and no image is in GHCR                    | `docs/RELEASE.md` § One-time setup; q865                            |
| **TASK-096b** | The VPS, bootstrapped: `infra/k8s/bootstrap/01…07`, with its acceptance run against the real node, not `jeiger-k3s` | `infra/k8s/bootstrap/README.md`; `evidence/acceptance.txt` (local)  |
| **TASK-096b** | The production data plane: P37's `infra/k8s/data` with TLS **verified**, not the compose stack                      | `infra/release/local/README.md` § Deviations 1–3                    |
| **TASK-096b** | The `prod` GitHub Environment with a required reviewer who is **not** the person who pushes the tag                 | `docs/RELEASE.md` § 3; `prevent_self_review`                        |
| **TASK-096b** | Production smoke and admin accounts, created by a person, with second-factor handling decided                       | PRD §12 q204 (answered for staging only)                            |
| **TASK-096b** | `GAME_SERVICE_TOKEN`: rotate it, and expire any retained logs holding the clear-text value                          | PRD §12 q857                                                        |
| **TASK-096b** | SealedSecrets for all eight deployables, from `infra/helm/jeiger/docs/SECRETS.md`                                   | `fleet-secrets.sh` is the rehearsal's stand-in and must not be used |
| **TASK-096b** | Real provider credentials: Stripe live and Connect, Apple and Google billing, Twilio, email, FCM and APNs, CAPTCHA  | a provider without its secret resolves as unavailable, not broken   |
| **TASK-096b** | Store app ids in the two `.well-known` documents (`smoke.sh` only warns when they are empty)                        | `CHECKLIST-release.md` § After it is live                           |

## 2. The code, at the tag

| Status             | Item                                                                                               | Evidence                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| **Done (staging)** | lint, typecheck and `format:check` clean across the workspace                                      | 23/23 turbo tasks                                         |
| **Done (staging)** | Unit and integration suites green; coverage at or above 80% on every axis                          | 93.01 / 87.32 / 92.38 / 94.12, 695 files                  |
| **Done (staging)** | Contract tests (OpenAPI surface and per-tier snapshots) pass                                       | in the same run                                           |
| **Done (staging)** | Phase-4 Playwright journeys in Chromium and WebKit (web, business, admin)                          | evidence file § Browsers                                  |
| **Done (staging)** | `pnpm audit --audit-level=high` clean                                                              | exit 0; 3 moderate                                        |
| **Done (staging)** | Every migration since the previous release is backward-compatible                                  | 60 migrations, all additive; one narrowed CHECK justified |
| **Done (staging)** | No catalogue-built CHECK has drifted on the long-lived database                                    | 211 checked, 0 drifted                                    |
| **Done (staging)** | The rendered chart matches its snapshot                                                            | `verify.sh`: 3,714 lines                                  |
| **Done (staging)** | Every image builds from a clean context                                                            | 8/8, after the swagger peer fix                           |
| **TASK-096b**      | CI (`ci.yml`) green on the tagged commit. It has never run, for the same reason as §1's first line | —                                                         |
| **TASK-096b**      | Images built and signed by `deploy.yml` (SBOM and provenance), not by `build-fleet.sh`             | `docs/RELEASE.md` § The images                            |

## 3. The release

| Status             | Item                                                                                                 | Evidence                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| **Done (staging)** | `deploy.sh`: the migration hook, the rollout, then the smoke gate                                    | revision 13, smoke 25/25                 |
| **Done (staging)** | The seed hook completed                                                                              | `jeiger-seed` Complete                   |
| **Done (staging)** | PDD §19 step 3's pilot re-applied after the release reset it                                         | `pilot-date-events.sh` 22/22             |
| **Done (staging)** | Phase-4 flags moved progressively: two waves, 10% → 100% → enabled, smoke after every step           | `phase4-flags.sh`; PRD §12 q864          |
| **Done (staging)** | PDD §19 step 4: a fee stream expanded with no deploy                                                 | `fee-stream.sh`                          |
| **Done (staging)** | `virtual_goods` stays off until the legal sign-off                                                   | both pilot scripts and `phase4-flags.sh` |
| **Done (staging)** | Phase-5 flags (`v0.5.0`): two waves, 10% → 100% → enabled, smoke after every step; nine held         | `phase5-flags.sh`; PRD §12 q1204         |
| **TASK-096b**      | The same four steps against `prod`: the tag without a prerelease suffix, after the reviewer approves | `CHECKLIST-release.md`                   |
| **TASK-096b**      | `smoke.sh --ingress`: real hostnames and certificates                                                | the rehearsal has no public ingress      |

## 4. After it is live

| Status             | Item                                                                                                                                                                                                              | Evidence / owner                       |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| **Done (staging)** | Every staging pod on the new image, zero restarts after the rollout                                                                                                                                               | evidence file § Rollout                |
| **TASK-096b**      | Grafana: the SLO panels have **series** (a zero over no series looks healthy)                                                                                                                                     | `CHECKLIST-release.md`; P40            |
| **TASK-096b**      | **Dashboards green for 24 hours**: the acceptance line of TASK-096, moved here because it needs production                                                                                                        | —                                      |
| **TASK-096b**      | No new alerts; queue depth falling, not growing                                                                                                                                                                   | `RUNBOOK-incident.md`                  |
| **TASK-109**       | Security audit, secrets rotation, DR drills with timestamps, NFR numbers measured                                                                                                                                 | `Pending_Tasks.md` TASK-109            |
| **TASK-110**       | Store releases of the phone app                                                                                                                                                                                   | `Pending_Tasks.md` TASK-110            |
| **TASK-110**       | Before any pinned staging or prod mobile build: the next leaf key generated and stored, its digest the second `JEIGER_TLS_PINS` value, the ingress keys stable (`private-key-rotation-policy: Never`, TASK-109a3) | `apps/mobile/README.md` § The next key |

## What this checklist cannot do

It cannot approve production, and it cannot be finished by the person who pushed the tag. A line marked
**Done (staging)** proves that the step works. It proves nothing about production, which does not exist yet.
