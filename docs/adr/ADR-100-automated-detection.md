# ADR-100 — Automated detection: five text detectors, the Deception Detector, and a record that can be measured

- **Status:** Accepted
- **Date:** 2026-09-21
- **Prompt:** P85b · TASK-085b
- **PRD:** `TS-3` · **Feature map:** §31 row 4, §31 row 5, §40 · **PDD:** §4 `trust`, §5.2 `cases`, §21
- **Supersedes nothing.** Extends ADR-032 (cases and enforcement), ADR-072 (`TRUST_DETECTIONS`), ADR-078 (location spoofing) and ADR-099 (the media detectors).

## Context

Feature map §31 row 4 is one sentence with nine things in it:

> "Automated: spam, fake-profile & fake-review detection,
> scam/financial-solicitation, hate/harassment, Deception Detector
> (behavior/device risk scoring, model versioning), Private Detector,
> weapons/QR/stolen-photo detection, duplicate listings/groups, fraud flags,
> location spoofing | — | — | Model config, thresholds, feedback dashboards, ML
> admin"

Four of the nine were already built, by prompts that each closed one and said so:

| Already built             | Where                                                                     |
| ------------------------- | ------------------------------------------------------------------------- |
| Location spoofing         | P70 · `location-spoof.ts`, `LocationFixService` (ADR-078)                 |
| The Private Detector      | P85a · `MediaDetectorPass` (ADR-099)                                      |
| Weapons / QR / stolen     | P85a · the same call                                                      |
| Duplicate listings/groups | P19 · `business.duplicate_thresholds`, P42 · `group.duplicate_thresholds` |

So this decision covers the remaining five plus the Deception Detector, and
`PolicyScanService` is where P25 said they would go:

> "`TS-3`'s detectors — spam, fake profiles, scam solicitation, hate, the
> Deception Detector — are P85's, none of them exists, and none of them is
> invented here. What exists instead is the _deterministic_ half, which would
> still be worth running after P85 lands."

Three further seams were cut in advance: `PolicyFinding.confidence` "exists for
P85, whose detectors are scored"; `cases.reporter_id` is nullable so
`TRUST_DETECTIONS` can open a case with no reporter (ADR-072); and
`TrustDetectionInput` was written with no score field precisely so P85 could add
optional ones without touching five callers.

## Decision

### 1. `POLICY_SCAN` rebinds to a pass that composes the rules

`{ provide: POLICY_SCAN, useExisting: PolicyDetectorPass }`.
`PolicyScanService` runs first and always, and its findings stand whatever a
model says: a regular expression is the right tool for "this listing has a phone
number in the description", it costs nothing and it cannot hallucinate. **Not one
caller changed** — `modules/group` has injected the same token since P42 — which
is the shape ADR-099 §1 took for `MODERATION_PIPELINE`.

### 2. Two acts, and enforcement is not one of them

`trust.detector_thresholds` **opens a Trust & Safety case** so a moderator looks.
`trust.detector_flag_thresholds` **annotates a queue item** so a reviewer already
looking looks harder. Nothing warns, removes, restricts, suspends or bans.

This is P70's posture ("nothing is decided by a machine until an administrator
says so") and ADR-099 §2's, one step further along, because a _case has a
subject who can be actioned_ where a held photograph does not. It is enforced
three ways rather than asserted once:

- `TrustDetectionOutcome` has nowhere to put an action — a type, not a check;
- `detectors-never-enforce.test.ts` greps `modules/trust/detections/**` for
  `EnforcementService`, `RestrictionService`, `RESTRICTIONS` and the
  `trust.action` event, the "append-only by the absence of a code path" shape
  P58 and P64 established;
- and the module exports no way to enforce, which its README has said since P25.

Auto-enforcement would be a deliberate departure and would need its own ADR.

### 3. Both thresholds ship with no default, and an unset one is silence

`moderation.thresholds`' argument, sharpened: what a detector reads here is
**what people wrote to each other and about each other**. So the two keys that
_decide_ have no default, `ConfigStore.get` refuses rather than inventing, and
`trustDetectorsActive` asks that question **before the model is reached at all**.
A fresh deployment therefore sends nothing to a vendor — not "discards the
answer".

There are four independent switches and **three of them ship closed**: the
`trust_detectors` flag (`disabled`), an **unregistered**
`trust.detector_prompt_key`, and two empty threshold maps — any one of which is
enough, and the threshold check runs first so nothing is even composed.

The fourth, `ai.enabled`, **defaults to `true`** and is stated here rather than
counted as closed. ADR-034 made it a _kill switch_ on the argument that one
whose default is "killed" is one nobody exercises until the day they need it,
and it is inert on a fresh install only because `ai.providers` has no value.
(ADR-099 §4's header describes it as shipping off; that was already inaccurate
about the same key, and this decision does not repeat it.)

### 4. Five detectors, one prompt

ADR-097's rule for ADR-099's reason: five calls would cost five times as much for
the same words and could disagree with one another about one submission. The
prompt answers `{"scores": {...}, "evidence": {...}}` and is told the fields and
**nothing about who wrote them** — no account id, no display name, no history.
`fake_profile` is exactly the detector where a visible author would be
indistinguishable from a rule about which kinds of people look fake.

Unlike an image, the text **is** scrubbed: `AiService` applies the prompt row's
`guardrails_json.scrubPii`, and ADR-034's note applies — redacting an address out
of "does this look like a scam" destroys the signal, so the honest shipped state
is a prompt that scrubs nothing and an operator who knows they chose that.

### 5. A detector may not speak about a subject it does not cover

`TRUST_DETECTOR_SUBJECTS`, with `ReportReasonMetadata.entityTypes`' convention
(an empty list means every type). `fake_review` is a meaningless question about a
group description, and a prompt asked for every score will cheerfully return all
six. The rule is applied twice — the prompt is only _told_ the detectors that
apply, and `trustDetectionOutcome` drops the rest whatever they scored.

**The universe is an argument, not a default**, and the self-review pass is what
made it one. `deception` lists `user` among its subjects, so the text pass over
a _profile_ would otherwise let a chat prompt's `deception` score open a case
under `model_key = trust.detectors` — and take that account's per-day
`trust_detections_unique` row, silently stopping the real Deception Detector
from filing its own finding. Any deployment running that detector must set its
threshold, so the path would have been armed by exactly the configuration that
turns the feature on. The text pass passes `TEXT_TRUST_DETECTORS`; nothing
passes the whole list.

**`null` means the caller could not say what this is**, which happens for real:
`GroupApprovalService.submit` scans and _then_ inserts. Only a detector that
applies to everything may answer then, and a subject-less scan can annotate and
can never open a case — there is nothing for a case to be about, and an item in
an approval queue is already in front of a reviewer.

### 6. A quotation is verified, never trusted

The model returns the text it scored; `locateEvidence` looks for it in the
fields, case-insensitively and whitespace-normalised, and **drops it when it is
not there**, keeping the finding. That is P84a's rule — anything a model names
that was not offered reads exactly like something real — and a moderator
deciding a case is the worst possible reader of an invented quotation.

The excerpt is cut from the **original**, through an index map the normaliser
keeps. Slicing the normalised string instead returns, by the definition of
`indexOf`, exactly the needle — which is the _model's_ words, lower-cased:
`BUY MY COURSE!!!` would reach the moderator as `buy my course`, losing the
shouting that is itself the signal and becoming indistinguishable from a
quotation the model invented and happened to match case-insensitively.

### 7. The finding is recorded before the case is opened, and once a day

`trust_detections_unique` is `(detector, entity_type, entity_id, found_on)`,
which is `location_spoof_findings`' per-day rule and `rps_cheat_reports`'
insert-then-file order. Three consequences: a profile edited fifty times in a day
produces one finding per detector; only a row this call _inserted_ is filed, so a
case is opened once; and a filing that failed leaves `case_id NULL`, which the
console shows as "not filed" — a better failure than a finding that vanished.

There is no `filed` boolean: it would be exactly `case_id IS NOT NULL`, and
P82a's lesson is that a CHECK asserting an equivalence eventually refuses a state
that is true.

The row records the **threshold that was in force**, not just the score, so an
operator moving a number afterwards cannot rewrite what was decided at the time.
It records **no text**: the quotation lives on the finding beside the queue item,
under the owning module's own retention.

### 8. The Deception Detector is arithmetic, and its model is a row

"behavior/device risk scoring" is `deceptionRisk` — seven signals, weights,
normalised to 0…1 so it shares one threshold map with the five a model answers.
Not one signal is evidence on its own (a new account is how everybody starts; a
shared device is a family), which is why the _weights_ have a working default and
the _deciding_ number has none — `trust.location_spoof_rules`' split.

"model versioning" is `detection_models`, with `ai_prompts`' two indexes for
`ai_prompts`' reasons: `(key, version)` unique so a version is never rewritten,
and a **partial unique on `key` where active** so the database rather than a
service's care guarantees one live model. It ships **empty**; with no row the
catalogued weights score and the finding records `model_version NULL`. Seeding it
would make an operator's first edit look like a change to somebody's decision
rather than the first decision anybody made.

Its facts come from four owners, and the device half is `identity`'s, through a
new closed port — **`ACCOUNT_SIGNALS`**, which answers _numbers_ and never rows.
A caller cannot learn a device hash, a user agent or which other accounts share a
device, only how many. **No IP address leaves in any form, not even a hash**: a
keyed one exists on `user_devices` so a support agent can tell "same network"
from "somewhere else" during an account-takeover report (PDD §15, P12's lawful
basis), and a nightly risk score is not that — and a "same IP" signal would be
catastrophically wrong behind carrier-grade NAT anyway.

**A fact that cannot be read raises nothing.** `assessLocationFix`'s rule in its
own words: a detector that read an outage as suspicion would open cases about
everybody the first time a replica could not reach a database. The
`unverified_contact` signal is the sharp case — `users_identifier_check` requires
an address _or_ a number, so treating the absent half as unverified would fire it
on every email-only account in the platform.

### 9. It scores only accounts this module has heard about

The nightly pass (`trust-detection` queue, `trust.deception_scan_cron`) takes its
candidates from the union of this module's **three own sources** inside
`trust.deception_lookback_days`: a report somebody filed, a case anybody opened,
and a P70 spoof finding. The second matters more than it looks — a detector
opens a case with **no report at all**, which is what `TRUST_DETECTIONS` is for,
so reports alone would miss precisely the accounts this rule exists for. A
source that cannot be read contributes nothing rather than failing the pass.

There is no "every account" query and there must not be: `users` is
`identity`'s, and a nightly full scan of it is a table scan that grows for ever.

The consequence is stated rather than left to be discovered: an account nothing
in this module has ever touched is never scored, so `new_account` +
`device_shared` + `unverified_contact` alone will not raise a case however
heavily they are weighted. **The detector answers "is what we already noticed
part of a pattern?", never "who looks suspicious?"** — and that is the right
question for a machine to ask about a person.

### 10. A threshold nobody can measure is not tunable

`PRD TS-3` says "with tunable thresholds", and §31 row 4 says "feedback
dashboards". `detection_feedback` is the measurement: one row per detection.

A **case decision derives one** — dismissed is a false positive, actioned is a
true one — recorded outside the decision's transaction and never able to fail it,
because a detector's bookkeeping must not be able to roll back a suspension. A
**moderator's explicit mark replaces a derived one and never the reverse**, which
is a `WHERE` on the upsert rather than a read-then-write, so two people acting at
once cannot lose an answer. The source is recorded because a dismissal has other
reasons — a duplicate case, a deleted account — and a dashboard that could not
separate the two would report a rate it could not defend.

`falsePositiveRate` is `null` where nobody has judged, never zero. A detector
that has never been checked reporting "0% false positives" is the most misleading
number the console could show, and it is the number every fresh deployment would
start with.

### 11. Duplicates are not re-implemented, and `repeated_submission` stays unproduced

`business.duplicate_thresholds` (P19) and `group.duplicate_thresholds` (P42)
already answer it, each in the module that owns the submission queue and each
writing its own `duplicate_of_id` and `duplicate_score`. A weaker second check
here would be a second answer to one question — P25's argument, unchanged.

### 12. The console reads, measures and versions. It cannot act.

`/admin/trust/detections` is `permission.case.read` for the reads (non-mutating,
so the derived Read-only Auditor holds it) and `permission.case.manage` for the
feedback and the model versions. There is **no decision route**: acting on a
subject stays `AdminCasesController`'s behind that desk's own queue permission,
because a second door into enforcement with a different guard is what P55 warns
against. The thresholds are **explained and not edited** — they are `config`
rows, and Settings is the editor every config row already has (P54's rule).

## Consequences

- A fresh deployment behaves exactly as it did before P85b: the deterministic
  policy scan runs, and nothing else.
- Turning the detectors on is four decisions, and the last two of them are
  numbers nobody else can choose for an operator.
- `modules/trust` gains its first background job and keeps its "no `forRoot()`"
  invariant: `trust-jobs.module.ts` is the escape hatch P70 opened.
- `identity` gains its fourth closed port, and it is the one whose _refusals_
  matter most — a device list would be a way to enumerate a stranger's devices
  from another module.
- Two new callers of `POLICY_SCAN` (`content`'s reviews, `profile`) mean two new
  places a submission waits on a bounded model call, which is why
  `trust.detector_timeout_ms` is far below `ai.timeout_ms` and why every failure
  answers the rules-only findings.
- **Open.** Whether a _repeated_ media detection on one account should file
  (ADR-099 §10 left it open and it is a TASK-085b-shaped rule, deliberately not
  taken here); whether a deployment turning the text detectors on needs anything
  beyond a configuration change; and what an operator's first threshold should be
  when there is no feedback to derive it from. PRD §12 q615–q618.
