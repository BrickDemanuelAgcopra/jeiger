# ADR-032 — Cases, the enforcement ladder, restrictions and the support console

**Status:** Accepted · **Date:** 2026-09-10 · **Prompt:** P25 · TASK-025
**Requirements:** `TS-1`, `TS-2` · **Design:** PDD §4 `trust`, §5.2 `cases`, §6 step 3 · Feature map §31, §35, §38

## Context

`modules/trust` was the last empty PDD §4 scaffold. Four prompts had already
shipped report _intake_ and each wrote the same sentence into its own code:
`user_reports` (P24), `media_reports` (P17), `review_reports` and
`collection_reports` (P22) all say **"P25 owns the case"**. `report_reasons` was
a `CONTENT_CATALOGS` entry P16 shipped empty because "nothing consumes it until
P25 builds the report intake on top". Three permissions —
`permission.case.manage`, `permission.content.moderate`,
`permission.review.moderate` — were catalogued by P13 and gated no route.

PDD §5.2 gives the table its columns and no vocabulary; feature map §31 gives
four rows of verbs and no state machine; §38 gives a support console spanning
five modules. Everything below that is not transcribed from those is a working
default, and each one says so.

## Decision

### 1. N reports collapse into one case, and the database is what makes it safe

`reports` is the intake — one row per reporter per entity — and `cases` is the
queue item, holding PDD §5.2's exact column list. `cases.reporter_id` is the
**first** reporter, as §5.2 writes it; the rest hang off `reports.case_id`.

`cases_open_entity_unique` is a _partial_ unique index on
`(entity_type, entity_id) WHERE status NOT IN ('actioned','dismissed')`. Partial
in both directions: fifty reports of one photo are one queue item, and a case
decided six months ago does not stop a new one opening about the same entity —
an account that was warned and does it again is a second case, with the first
visible beside it.

`report_count` measures **agreement, not persistence**:
`reports_reporter_entity_unique` plus an `ON CONFLICT DO UPDATE` that reports
`xmax = 0` to distinguish an insert from an update. Without it, one determined
person could satisfy a `trust.routing_rules[].minReports` threshold alone.

**Consequence, and the one the integration suite found.** `openOrAttach` uses
`ON CONFLICT … WHERE … DO NOTHING` against that partial index rather than
catching the unique violation, because in PostgreSQL a constraint violation
_aborts the enclosing transaction_ — and this intake runs inside one, since a
case, a report and its evidence commit together. Catching would have needed a
`SAVEPOINT` per attempt: a round trip on the common path to serve the rare one.
`DO NOTHING` makes the loser's insert a no-op that waits for the winner and then
reads it.

### 2. `cases.actions_json` is PDD's record; `admin_audit` is the immutable one

§5.2 puts `actions_json` on the case, so it is a JSONB column and it is only
ever appended to — `column || :entry::jsonb` in SQL, never a read-modify-write,
so two moderators annotating at the same time both keep theirs.

The _guarantee_, though, is not the column. Every action also writes an
`admin_audit` row **inside the same transaction** through
`AuditService.record(record, manager)`, and that table has triggers against
UPDATE, DELETE and TRUNCATE installed by P07. The case's own record is for
reading; the audit row is what nothing can change.

There is exactly one write to `actions_json` that is not an append:
`markActionsDelivered` flips a single boolean on entries that reached the event
bus. It is worth the exception because the alternative is a console that shows
"suspend" and cannot say whether anything was suspended.

### 3. Seven of the thirteen actions are `trust.action` events, not calls

`modules/trust` may not write `users.status`, `user_badges`, `events` or
`groups`. So `DELEGATED_ACTIONS` — suspend, ban, suspend/close group, cancel
event, refund attendees, revoke badges — are recorded, audited and **published**,
and the owning module reacts: `modules/identity`'s `TrustEnforcementListener`
for the two account states, `modules/profile`'s `TrustBadgeListener` for badges.
The other four have no consumer until P42, P43 and P77.

One event name for thirteen actions, the `collection.updated` argument: every
consumer switches on `payload.action` and ignores the rest.

**Consequence, stated where it is paid.** The publish happens _after_ the
commit, because publishing inside would let a consumer suspend an account for a
case update that then rolled back. The other direction — a commit followed by a
failed publish — is an action recorded and not carried out, and that is why
`actions_json[].delivered` exists. A moderator sees "ban — not delivered" rather
than believing an account is banned.

### 4. A restriction is a row, and it reaches `can()` at step 3

Feature map §31's "restrict messaging / event creation" and "freeze payments"
leave something switched off, so `user_restrictions` is live state rather than a
case field, and it outlives its case (`ON DELETE SET NULL`, never `CASCADE`).
Lifting is a timestamp rather than a delete — an account's moderation history
has to show both that it was restricted and that somebody lifted it. Expiry is a
predicate in the read query (`expires_at IS NULL OR expires_at > now()`), so
there is no sweep to fall behind.

`USER_MODES` gains a third value, `restriction`, and
`RestrictionEligibilityHook` is the third contributor to
`ModeEligibilityRegistry`. **Step 3, not step 5 and certainly not step 4**:
`DENY_REASONS` is closed by PDD §6, `role` would be wrong because the account
gained no role, and `plan` is the first step whose denial carries an
`upgradePath` — so an account restricted for harassment would be shown a prompt
to buy something.

`RESTRICTION_GATES` maps `event_creation` to `event.create.meetup` and
`event.create.date` and maps the other two to **nothing**, because a DM is not a
`FeatureKey` and never should be: feature keys are what a plan sells, and
`dm.unlimited` is a ceiling on messaging rather than permission to message.
Those two are answered by the exported `RESTRICTIONS` port at the point of use —
`MessageService` before a send, `modules/commerce` (P26) before a charge.

**The port fails closed**, which is the opposite of `SOCIAL_GRAPH` and is
argued: a blocked pair leaking through an outage costs one unwanted message,
while a restriction leaking through is the platform failing to enforce a
decision it made about somebody who was harming people. The cost is that a
database outage stops messaging and event creation for everybody — an outage,
loudly, rather than a silent safety failure.

### 5. Role separation is the _queue_, not the route

Feature map §38 gives Content Moderator "the content moderation queue" and
Review Moderator "reported reviews", and P13's catalogue gave neither any way to
reach a case. Rather than inventing a role, the case permission is split three
ways:

| Permission               | Mutating | Held by                                                                                  | Means                                                                              |
| ------------------------ | -------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `permission.case.read`   | no       | the four moderation roles, Customer Support, and the Read-only Auditor **by derivation** | open the console, read a case, read an account's moderation history                |
| `permission.case.work`   | yes      | Content Moderator, Review Moderator, Business Verification, Trust & Safety               | assign, annotate, escalate, decide — **in the queues your other permissions open** |
| `permission.case.manage` | yes      | Trust & Safety                                                                           | the `trust_safety` queue itself, account restrictions, and appeal decisions        |

`CASE_QUEUE_PERMISSION` maps each queue to the permission that opens it and
`ENFORCEMENT_PERMISSION` maps each of the thirteen actions to one that already
exists in the catalogue. **No role gains a power it did not have.** The route
decorator names the coarse mutating permission — which is what
`admin-routes.e2e.test.ts` sweeps for — and the two questions that decide are
asked in the service, once the case and the body are read. That is the shape
`AdminUsersController.changeStatus` already used for suspend/ban/reinstate, and
for the same reason: a decorator cannot see a body.

**Consequence, stated rather than discovered.** Trust & Safety cannot revoke a
badge, cancel an event, freeze payments or refund attendees: those four levers
are Community Manager's and Finance/Billing's in §38's own role list, and the
enforcement console _composes_ permissions rather than overriding them. PRD §12
question 91 records it.

### 6. A case on somebody else's desk is a 404

Not a 403. Telling a Review Moderator that case `…c3f1` exists and sits in the
Trust & Safety queue is a disclosure, and it is the only thing they would learn
from the difference. The same rule governs an appeal on a case that is not about
the caller's account.

Symmetrically, a _reporter_ is never told which case their report joined:
learning it would tell them how many other people complained, which is somebody
else's business. `ReportReceiptResponse` carries no case id.

### 7. Six states and six appeal states, all of them a table

No document names either vocabulary, so `CASE_STATUSES` and `APPEAL_STATUSES`
are ADR-032 working defaults chosen as the smallest sets in which every verb §31
names has a state to be in. Both are expressed as **total transition maps** in
`@jeiger/contracts`, so "may this move" is a lookup and a test can enumerate
every allowed and every forbidden pair without knowing how the service is
written.

Three properties worth reading off them: a closed case leads only to `reopened`,
so a moderator cannot quietly add an action to a case decided last week;
`escalated` returns to `in_review` rather than to `open`, which is what tiered
review means; and `upheld`/`overturned` are terminal, because an appeal that can
be reopened by the person who lost it is an appeal with no end.

**`upheld` means the _case's_ decision stands.** The reading every appeals
process uses, stated because the opposite reading inverts the outcome.

**An overturned appeal lifts the restrictions the case imposed and reopens the
case — and un-bans nobody.** Half of undoing a decision is inside this module;
the other half belongs to whichever module carried it out, and automatically
reversing an enforcement decision on a state transition is not something a
machine should do.

### 8. `report_reasons` per entity type is the catalogue's `metadata`

P16 built `catalog_items.metadata` as an open record and wrote that "the
consuming module (P25 for reasons) is the one that knows the shape".
`ReportReasonMetadataSchema` is that shape — `entityTypes`, `priority`, `queue`,
`requiresNote` — read through the exported `CatalogService`. No second table, no
second CMS, no second localisation story.

**An empty catalogue does not stop anybody reporting.** A reason nobody
catalogued is accepted at face value; once at least one reason exists _for a
given entity type_, an unknown reason for that type is refused. That is the line
between "this deployment has curated its list" and "this deployment has not been
configured yet", and it is the position `media_reports.reason` took by not being
a foreign key.

A row whose metadata does not parse keeps the reason and loses the narrowing,
logged: a missing reason is a report nobody can file.

### 9. Two registries, because the console spans five modules

`ModerationQueueRegistry` (feature map §31 row 5) shows the approval queues that
are **not** cases — `modules/business`'s submissions today, P42's group
approvals later — as a count and a link. Not a decision: a queue's decision
lives behind that module's own permission and a decision route here would be a
second door with a different guard.

`SupportConsoleRegistry` (feature map §38's last row) is the dossier. A module
holding something a support agent needs registers a contributor; each panel
names its own permission; and `available: false` carries `unclaimed`,
`forbidden` or `failed` as three different facts, because an agent must not
confuse "this person has no subscription" with "the subscription module did not
answer".

Both are injected `@Optional()` by their contributors, because `TrustModule` is
not in the `indexer` deployable. That is deliberately weaker than
`DataRightsRegistry`'s posture, and the difference is what is at stake: a
missing erasure contributor leaves personal data behind, and a missing support
panel is a panel that says so.

The **conversation viewer** is not a panel. §38 calls it "(restricted)", so it
is a per-thread route behind `permission.user.impersonate`, it requires a stated
reason, and it writes `admin_audit` **before** the messages are returned — the
ordering `ErasureService` uses for its receipt, so a read that then failed is
still a read that happened.

### 10. Cases about an account survive its erasure

`TrustDataRightsContributor` deletes the reports a person **filed** and the
restrictions against them, and **keeps** the cases about them, nulling
`reporter_id` where it names them.

A moderation case is not personal data the subject controls: it is the
platform's record of a decision it made, usually because of harm to somebody
else. Deleting it would make "delete my account" a way to erase a ban and come
back clean, which is the most obvious abuse of a data-rights endpoint. The
lawful basis is legitimate interest in enforcing the platform's terms; PRD §12
question 93 flags it for a lawyer rather than an engineer.

### 11. No background work

Unlike every module since P09, `TrustModule` takes no `forRoot({ processors })`.
Restriction expiry is a predicate in the read query and an appeal window is
measured against `resolved_at`; both facts are cheaper to compute than to store,
and a scheduler here would be a thing that could fall behind.

## Consequences

- **Four report tables still exist.** `user_reports`, `media_reports`,
  `review_reports` and `collection_reports` are untouched: converging them would
  be a data migration across four modules on the commit that introduces the case
  model, and those modules would then be reading a table in `trust`.
  `POST /reports` is the intake every new surface uses. PRD §12 question 89.
- **Reporting an id that does not exist opens a case.** `modules/trust` cannot
  check that an entity exists without a sixth registry whose only effect would
  be to let a reporter distinguish "that id is real" from "that id is not" — an
  enumeration oracle pointed at private content. A case about an unresolvable id
  is one a moderator dismisses in a click. PRD §12 question 90.
- **Only an account can be appealed for.** A case about a photo has no appellant
  today, because "who owns this?" is `ContentSubjectRegistry`'s question and the
  console that would ask it is P32's. PRD §12 question 92.
- **The policy scan finds two things.** Contact details and external links.
  `prohibited_term` needs a wordlist, which is a policy document rather than
  code; `repeated_submission` is already `business.duplicate_thresholds`. Both
  kinds stay in the vocabulary so P85 and P42 have a name to emit under.
- **Every `trust.*` default is a working default.** Feature map §38 names
  "moderation thresholds" and nothing else about cases, so the eight config keys
  are ADR-032's. Two of them are `null` on purpose — nothing auto-escalates and
  a restriction nobody time-boxed does not quietly expire. PRD §12 questions
  94–96.

## References

- PRD `TS-1`, `TS-2`; PRD §12 questions 89–96
- PDD §4 (`trust`), §5.1, §5.2 `cases`, §6 step 3, §21
- Feature map §31 (all five rows), §35 (`report_reasons`), §38 (support console,
  internal roles)
- ADR-016 (notification engine — `reviews_content.moderation_result`), ADR-023
  (empty catalogues), ADR-024 (a moderation seam with no detectors), ADR-031
  (`SOCIAL_GRAPH`, and the fail-open posture this one inverts)
- `apps/api/src/modules/trust/README.md`
