# `trust` module

**PRD areas:** `TS-1`, `TS-2`, `VER-1` (P70), `TS-3` (`GEO-3` location spoofing P70; the account and text detectors P85b) · **Implemented by:** P25 · TASK-025, P70 · TASK-070, P85b · TASK-085b
**Source of truth:** PDD §4, §5.2 `cases`, §6 step 3 · Feature map §31, §35, §38 · ADR-032

Reports, cases, enforcement, restrictions, appeals, the moderation board and the
customer support console.

## What is here

| Folder          | What it owns                                                                                        |
| --------------- | --------------------------------------------------------------------------------------------------- |
| `reports/`      | `POST /reports` — one intake for all seventeen entity types §31 lists — and the `reports` table     |
| `reasons/`      | `report_reasons` per entity type, read from the `catalog_items` catalogue P16 shipped empty         |
| `cases/`        | the `cases` table, the queue, routing, assignment, tiered review and the decision                   |
| `enforcement/`  | the thirteen actions of §31 row 3, `user_restrictions`, and the PDD §6 step 3 hook                  |
| `appeals/`      | the appeal state machine, the subject's half and the reviewer's                                     |
| `queues/`       | `ModerationQueueRegistry` — the approval queues that are **not** cases                              |
| `policy/`       | the deterministic half of the policy scan — contact details, links, prohibited terms                |
| `support/`      | `SupportConsoleRegistry` and feature map §38's dossier                                              |
| `verification/` | P70 · `VER-1`: selfie and ID attempts, the review queue, the Veriff adapter and webhook             |
| `location/`     | P70 · `GEO-3`: a reported GPS fix checked for spoofing, filed as a case once a day                  |
| `detections/`   | P85b · `TS-3`: the five text detectors, the Deception Detector, the finding record and the feedback |

## What it exports, and to whom

Six seams and no more (P50 added `TRUST_REPORTS`, P64 `TRUST_DETECTIONS`).
Never a store, never a service.

| Export                    | Asked by                                                        | Answers                                                                                                                 |
| ------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `RESTRICTIONS`            | `social` (P25), `commerce` (P26)                                | is this account restricted from messaging / from being charged                                                          |
| `POLICY_SCAN`             | `group` approvals (P42), `content` reviews and `profile` (P85b) | what should a reviewer look harder at — the deterministic rules **and** `TS-3`’s detectors                              |
| `ModerationQueueRegistry` | the module that owns an approval queue                          | claims `business_submissions`; P42 claims `group_approvals`                                                             |
| `SupportConsoleRegistry`  | any module with a §38 support panel                             | claims `moderation`, `appeals` here; `account`/`devices`/… in `identity`; `subscription`/`entitlement` in `entitlement` |
| `TRUST_REPORTS`           | `event` comments, `group` discussions (P50)                     | file a report on a person's behalf through `ReportService.file`, answering the case id for the owner's own queue        |
| `TRUST_DETECTIONS`        | `game`'s cheat scan (P64), this module's own detectors (P85b)   | open or attach a case with **no reporter** — a finding a rule produced, never a decision                                |

A module that wants to _report_ something does it over HTTP. A module that wants
to _enforce_ something does not: enforcement is a moderator's decision on a
case, and there is no service call for it.

## What it asks of other modules

| Injected                                        | From                         | Why                                                                                                                                                          |
| ----------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SUPPORT_CONVERSATIONS`                         | `social`                     | §38's restricted conversation viewer. `social` owns `conversations` and `messages`; this module owns the permission, the mandatory reason and the audit row. |
| `ACCOUNT_SIGNALS`                               | `identity` (P85b)            | device and account **numbers** for the Deception Detector — never a row, and never an IP in any form                                                         |
| `CatalogService`                                | `taxonomy` (`@Global()`)     | the `report_reasons` catalogue                                                                                                                               |
| `ConfigStore`, `AuditService`, `RbacService`    | `config` (`@Global()`)       | product rules, the immutable audit, the permission questions                                                                                                 |
| `NotificationsService`                          | `notification` (`@Global()`) | `reviews_content.moderation_result`                                                                                                                          |
| `ModeEligibilityRegistry`, `DataRightsRegistry` | `entitlement`, `infra`       | the two registries this module contributes to                                                                                                                |

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder. Other modules reach it through the six
  exported seams or through the `trust.action` domain event.
- **Nothing outside reads `cases`, `reports`, `user_restrictions`,
  `trust_detections`, `detection_models` or `detection_feedback`.**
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

## Automated detection (P85b · `TS-3`, ADR-100)

```
detections/text-detector.service.ts      one prompt, five detectors, four independent off-switches
detections/policy-detector.pass.ts       POLICY_SCAN, composing PolicyScanService — not one caller changed
detections/deception.service.ts          behaviour + device risk, over ACCOUNT_SIGNALS and this module's own rows
detections/detection.store.ts            trust_detections, detection_models, detection_feedback
detections/detection-feedback.service.ts a case decision becomes a verdict; a moderator's overrules it
detections/detection-console.service.ts  the findings, the tally, the model versions
detections/admin-detections.controller.ts /admin/trust/detections — reads and measures; it cannot act
detections/detection.jobs.ts             the `trust-detection` queue; its processor is trust-jobs.module.ts
```

- **Two acts, and enforcement is not one of them.** `trust.detector_thresholds`
  opens a case; `trust.detector_flag_thresholds` annotates a queue item. Both
  ship with **no default**, so a fresh deployment sends no text to a vendor —
  and `detectors-never-enforce.test.ts` greps the folder for anything that could
  take a `TS-2` action.
- **A finding is recorded before the case is opened, and once a day**
  (`trust_detections_unique`), so a filing that failed leaves a row with
  `case_id NULL` rather than a finding that vanished. `location_spoof_findings`
  and `rps_cheat_reports` again.
- **A scan with no subject annotates and never files.** A group submission is
  scanned before the row exists, and an item in an approval queue is already in
  front of a reviewer — which is what a case would have achieved.
- **The Deception Detector is arithmetic, not a model.** `deceptionRisk` in
  `@jeiger/contracts`, versioned by a `detection_models` row with `ai_prompts`'
  two indexes. With no version written the catalogued weights score, and the
  finding records `model_version NULL`.
- **It scores only accounts this module has heard about** — the union of a
  report, a case (a detector opens one with no report at all) and a P70 spoof
  finding. There is no "every account" query and there must not be: `users` is
  `identity`'s. So the detector answers "is what we already noticed part of a
  pattern?", never "who looks suspicious?".
- **Duplicate listings and groups are not here.** P19 and P42 built them with
  their own thresholds and their own `duplicate_of_id` columns; a weaker second
  answer here would be a second answer to one question, so
  `repeated_submission` is still an unproduced `POLICY_FINDING_KINDS` entry.

## What is deliberately not here

| Not here                                                                         | Where             | Why                                                                           |
| -------------------------------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------- |
| The Private Detector and the media family                                        | P85a              | Pixels rather than text: `MODERATION_PIPELINE` in `modules/content` (ADR-099) |
| The four older report tables                                                     | their own modules | Converging them is a data migration across four modules; PRD §12 question 89  |
| Consumers for `cancel_event`, `suspend_group`, `close_group`, `refund_attendees` | P42, P43, P77     | Recorded and published today; `delivered: false` says so                      |
| A group-approval queue contributor                                               | P42               | `ModerationQueueRegistry` is here and unclaimed for it                        |

## Deployables

`api-core`, `api-worker` and **not** `indexer`. Still no `forRoot()`: restriction
expiry is a predicate in the read query and an appeal window is measured against
`resolved_at`, so the module itself has no background work. The two things that
genuinely are periodic — P70's photo compare and P85b's nightly deception scan —
live in `trust-jobs.module.ts`, which `api-worker` imports alone. The two cross-module
contributors that would otherwise fail to resolve in `indexer` inject their
registries `@Optional()`.
