# `trust` module

**PRD areas:** `TS-1`, `TS-2`, `VER-1` (P70), `GEO-3`/`TS-3` location spoofing (P70; the rest of `TS-3` is P85) · **Implemented by:** P25 · TASK-025, P70 · TASK-070
**Source of truth:** PDD §4, §5.2 `cases`, §6 step 3 · Feature map §31, §35, §38 · ADR-032

Reports, cases, enforcement, restrictions, appeals, the moderation board and the
customer support console.

## What is here

| Folder          | What it owns                                                                                    |
| --------------- | ----------------------------------------------------------------------------------------------- |
| `reports/`      | `POST /reports` — one intake for all seventeen entity types §31 lists — and the `reports` table |
| `reasons/`      | `report_reasons` per entity type, read from the `catalog_items` catalogue P16 shipped empty     |
| `cases/`        | the `cases` table, the queue, routing, assignment, tiered review and the decision               |
| `enforcement/`  | the thirteen actions of §31 row 3, `user_restrictions`, and the PDD §6 step 3 hook              |
| `appeals/`      | the appeal state machine, the subject's half and the reviewer's                                 |
| `queues/`       | `ModerationQueueRegistry` — the approval queues that are **not** cases                          |
| `policy/`       | the rules-only policy scan (`TS-3`'s detectors are P85)                                         |
| `support/`      | `SupportConsoleRegistry` and feature map §38's dossier                                          |
| `verification/` | P70 · `VER-1`: selfie and ID attempts, the review queue, the Veriff adapter and webhook         |
| `location/`     | P70 · `GEO-3`: a reported GPS fix checked for spoofing, filed as a case once a day              |

## What it exports, and to whom

Five seams and no more (P50 added `TRUST_REPORTS`). Never a store, never a service.

| Export                    | Asked by                                        | Answers                                                                                                                 |
| ------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `RESTRICTIONS`            | `social` (P25), `commerce` (P26)                | is this account restricted from messaging / from being charged                                                          |
| `POLICY_SCAN`             | `business` submissions, `group` approvals (P42) | what should a reviewer look harder at                                                                                   |
| `ModerationQueueRegistry` | the module that owns an approval queue          | claims `business_submissions`; P42 claims `group_approvals`                                                             |
| `SupportConsoleRegistry`  | any module with a §38 support panel             | claims `moderation`, `appeals` here; `account`/`devices`/… in `identity`; `subscription`/`entitlement` in `entitlement` |
| `TRUST_REPORTS`           | `event` comments, `group` discussions (P50)     | file a report on a person's behalf through `ReportService.file`, answering the case id for the owner's own queue        |

A module that wants to _report_ something does it over HTTP. A module that wants
to _enforce_ something does not: enforcement is a moderator's decision on a
case, and there is no service call for it.

## What it asks of other modules

| Injected                                        | From                         | Why                                                                                                                                                          |
| ----------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SUPPORT_CONVERSATIONS`                         | `social`                     | §38's restricted conversation viewer. `social` owns `conversations` and `messages`; this module owns the permission, the mandatory reason and the audit row. |
| `CatalogService`                                | `taxonomy` (`@Global()`)     | the `report_reasons` catalogue                                                                                                                               |
| `ConfigStore`, `AuditService`, `RbacService`    | `config` (`@Global()`)       | product rules, the immutable audit, the permission questions                                                                                                 |
| `NotificationsService`                          | `notification` (`@Global()`) | `reviews_content.moderation_result`                                                                                                                          |
| `ModeEligibilityRegistry`, `DataRightsRegistry` | `entitlement`, `infra`       | the two registries this module contributes to                                                                                                                |

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder. Other modules reach it through the four
  exported seams or through the `trust.action` domain event.
- **Nothing outside reads `cases`, `reports` or `user_restrictions`.**
- Product rules are `config` rows (`trust.*`, catalogued in
  `packages/contracts/src/config-keys.ts`), never constants here.

## Four things worth knowing before changing anything

**1. `admin_audit` is the record, not `cases.actions_json`.** The JSONB column is
appended to and never rewritten, but the _guarantee_ is the audit row written in
the same transaction — that table has triggers against UPDATE, DELETE and
TRUNCATE. The one exception is `markActionsDelivered`, which flips a single
boolean; see its own note.

**2. Role separation is the queue, not the route.** The decorator names the
coarse mutating permission so `admin-routes.e2e.test.ts` can sweep for it; what
actually decides is `CASE_QUEUE_PERMISSION[case.queue]` and
`ENFORCEMENT_PERMISSION[action]`, asked in the service once the body is parsed.
Adding a route means adding both.

**3. Restrictions fail closed.** `RestrictionService` answers "restricted in
every way" when it cannot read, and `RestrictionEligibilityHook` denies. That is
the opposite of `SOCIAL_GRAPH` and it is argued in ADR-032 §4 — do not "fix" it.

**4. Seven of the thirteen actions are events.** `DELEGATED_ACTIONS` in
`@jeiger/contracts` is the list. An action in it with no consumer in the running
process is an action **recorded and not carried out**, which the case says in
`actions_json[].delivered` rather than leaving anybody to infer.

## Person verification and spoof detection (P70, ADR-078)

```
verification/person-verification.entity.ts   person_verifications, location_spoof_findings
verification/person-verification.store.ts    every statement; one open attempt per kind (OpenAttemptExistsError), findings once a day
verification/person-verification.service.ts  start photo/id, the compare job, provider decisions, the review decision, re-verification, the summary
verification/providers/face-compare.ts       FACE_COMPARE seam — `none` ships (every selfie reaches a person)
verification/providers/id-verification.ts    IdVerificationAdapter + VeriffAdapter (sessions, HMAC over the raw body)
verification/me-verification.controller.ts   /me/verification (universal waivers)
verification/admin-verification.controller.ts  /admin/verification — permission.verification.read / .review, audited
verification/veriff-webhook.controller.ts    POST /webhooks/veriff (signed-callback)
verification/verification-media-owner.contributor.ts  claims the private `verification` media owner type
location/location-fix.service.ts            GPS vs IP vs velocity → TRUST_DETECTIONS, last fix only where lawful
trust-jobs.module.ts                         the `verification` queue's processor, in api-worker alone
```

- **Nothing is decided by a machine until an administrator says so**: `verification.photo_rules` ships null
  thresholds, and an under-age estimate goes to a person and opens a case (PRD §12 q408).
- **The badge is profile's**, set through `VERIFICATION_BADGES`; the latest verification decision wins (q410).
- **No document number or date of birth is stored**; the provider's birth date answers "under age" and is dropped.
- **Everything after a decision runs after its commit** (badge, notice, case), so a rolled-back decision
  announces nothing.
- The support console's `verification` panel (identity's) reads the two badges through the same port.

## What is deliberately not here

| Not here                                                                         | Where             | Why                                                                                                 |
| -------------------------------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------- |
| `TS-3` automated detection                                                       | P85               | The seam is `PolicyScanService`, rules-only today — the posture `rules-only.pass.ts` took for media |
| The four older report tables                                                     | their own modules | Converging them is a data migration across four modules; PRD §12 question 89                        |
| Consumers for `cancel_event`, `suspend_group`, `close_group`, `refund_attendees` | P42, P43, P77     | Recorded and published today; `delivered: false` says so                                            |
| A group-approval queue contributor                                               | P42               | `ModerationQueueRegistry` is here and unclaimed for it                                              |

## Deployables

`api-core`, `api-worker` and **not** `indexer`. No `forRoot()`: there is no
background work, because restriction expiry is a predicate in the read query and
an appeal window is measured against `resolved_at`. The two cross-module
contributors that would otherwise fail to resolve in `indexer` inject their
registries `@Optional()`.
