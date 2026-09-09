# ADR-026 — Business listings: an hours engine without a dependency, one queue for seven flows, empty-by-design vocabularies, and an erasure that unclaims

**Status:** Accepted · **Date:** 2026-09-09 · **Prompt:** P19 · TASK-019
**Requirements:** `BIZ-1`, `BIZ-2`, `BIZ-4`, `BIZ-7`, `VER-2` (business and licence) ·
**Design:** PDD §5.2 `businesses`; PDD §6 step 3; feature map §7, §8, §30, §40

## Context

`modules/business` existed as one slice — the team routes P13 opened, because a team member is a
`user_roles` row — and held no table at all. Five finished modules were waiting on the one it did
not have:

- `packages/contracts`' `entitlement-context.ts` documents `request.categoryIds` as "attached by the
  module that owns the subject once it has looked it up (P19)", so PDD §6 step 3 had an input nobody
  wrote and `category_feature_eligibility` had a dimension it could never match on.
- `MEDIA_OWNER_TYPES` has carried an unclaimed `business` entry since P17, which `MediaOwnerRegistry`
  answers as a 403 on every upload.
- `service_areas.owner_type` already accepts `'business'`, with no owner to accept it for.
- `TaxonomyModule`'s `CategoryEligibilityHook` claims `venue.book` and had nothing to gate.
- `business.updated` is in `DOMAIN_EVENT_NAMES` with no publisher.

Feature map §7 and §8 also name eleven Super Admin surfaces by description and give values for none
of them: the hours engine, holiday templates, the duplicate-detection engine, claim approval,
highlight definitions, the response-quality badge's scoring, the Places-style API field config,
closure approval, the edit-review and investigation queues, and the new-listing-vs-existing decision.

Nine decisions follow. Every number below is a `config` row, so product or an operator can reverse it
without a deploy; every vocabulary that no document enumerates ships **empty** rather than invented.

## Decision

### 1. The hours engine is pure, and its time zones come from `Intl`

`evaluateOpenState(schedule, timezone, at)` in `packages/contracts/src/business-hours.ts` takes a
schedule, a zone and an instant and returns an answer. It reads no clock it was not given and no
database at all — the split `evaluateCategoryEligibility` and `computeProfileCompletion` already
make, and the reason the DST cases are asserted in a unit test with no container.

**No dependency was added.** `pnpm outdated` is clean and nothing time-zone aware was installed, so
the two conversions are built on `Intl.DateTimeFormat`, which Node ships with full ICU:
`zonedPartsOf` formats an instant into a zone's wall clock, and `instantOfZoned` solves back for the
offset in two passes. Adding Luxon or `date-fns-tz` would have bought a nicer API for a calculation
that is forty lines and a documented ambiguity.

**Both ambiguities are resolved deliberately.** A wall clock inside a **spring-forward gap** does not
exist, and resolves to the instant the clock jumps _to_ — so a shop opening at 02:00 on the US
transition opens at 03:00 rather than not at all. A wall clock in a **fall-back repeat** happens
twice, and resolves to the **earlier** pass — so a bar closing at 01:30 closes on the first, which is
what a customer standing outside wants and the conservative reading for anyone relying on "closed".

### 2. Five layers of precedence, and a closure applies to the day a shift _starts_ on

Permanent closure → temporary closure → the business's own special hours → an adopted holiday
template → the weekly schedule. A business's own dated row beats the template it adopted, because
overriding one date is exactly why a business adopts a template and then edits it.

`closes <= opens` means overnight, and a closure is applied against the date an interval **starts**
on — so "closed from the 5th" lets the night of the 4th finish rather than turning the lights off
mid-service at local midnight. Both closure kinds behave the same way, which is why the open-window
check runs before either.

### 3. A time zone nobody knows is `null`, not UTC

`openState` answers `null` when neither `businesses.timezone` nor the listing's `locations.timezone`
resolves. A caller renders "hours not available"; it does **not** render "closed". A business in
Sydney reported shut because the server is in London is a worse answer than no answer, and the two
are different facts.

### 4. Seven of feature map §8's flows are one queue

`business_submissions.kind` is `add | claim | transfer | relinquish | name_change | rebrand |
relocation`. All seven are _submit → an administrator decides → something happens to a listing_, and
`kind` says which something; `applyApproval` is the only place that branches on it. Seven tables
would be one state machine copied seven times and a queue an operator visits in seven places.

Reports are **not** in it. A submission is made by somebody with a stake in the listing and ends in
an edit; a report is made _about_ a listing by anybody and ends — for `duplicate` and `fraud` — in a
Trust & Safety case (P25). Which of §8's two queues a report lands in is **derived** from its kind,
never chosen, because letting a submitter pick would let a spammer pick the shorter one.

### 5. An approved claim grants `business.owner` in the same act

The module README has said since P13 that "nobody can bootstrap the first Owner here … at P19, from
the claim flow that creates the business". `SubmissionService.decide` is that: the decision, its
effect on the listing and its `admin_audit` row commit together, and the RBAC grant follows. A
listing claimed by an account that cannot open its dashboard is the failure this arrangement exists
to prevent.

`business.claim_auto_approve` defaults to **false**, and that is a safety decision rather than a
default: a claim hands somebody the dashboard, the inbox and eventually the billing relationship of a
business they may not own, and feature map §8 puts "Claim approval, ownership review" with an
administrator. The key exists so an operator running a verified-domain market can decide otherwise.

### 6. The duplicate-detection engine conjoins name and proximity; a phone match is decisive

Feature map §8 asks for "name + geo + phone similarity" and gives no numbers.
`scoreBusinessDuplicate` is pure and reads its four thresholds from
`business.duplicate_thresholds`:

- **A matching phone scores 1.** Two listings reachable on one number are one business or a hijack
  attempt, and either is a human's problem rather than a new row.
- **Name and proximity are a conjunction, not a sum.** A common name in another city is not a
  duplicate and neither is an unrelated shop next door; only the two together are. So the score is
  the name similarity _attenuated by distance_, not added to it.
- **A candidate with no pin falls back to name alone at a discount** — enough to reach review, never
  enough to auto-reject. Refusing a listing because it shares a name with something somewhere would
  block every second café.

The four defaults (`0.85`, `150 m`, `0.9`, `0.6`) have values rather than sitting in
`CONFIG_KEYS_WITHOUT_DEFAULT` because the _consequence_ of getting them wrong is a queue item rather
than a wrong charge: too loose sends a real listing to a human, too tight lets a duplicate through to
be merged later. Both are recoverable, and refusing to detect duplicates until somebody picks a
number would be worse than either.

**The candidate query deliberately over-fetches** — trigram-similar name _or_ within
`DUPLICATE_CANDIDATE_RADIUS_M` _or_ matching phone — because a candidate the query misses is a
duplicate nobody ever sees.

### 7. Per-category venue eligibility is enforced twice, and asked through the registry

`PATCH /businesses/:businessId/venue` carries `@Requires('venue.book')`, and
`BusinessCategoryContextGuard` has already put the listing's categories on the request — so PDD §6
step 3 refuses the _write_ for a category that may not be a venue, with no code in this module
knowing what a hotel is. `GET /businesses/venues` filters its _results_ the same way, because a
listing flagged venue-capable before an administrator wrote the rule stays flagged.

The search asks `ModeEligibilityRegistry.eligible('venue.book', { categoryIds })` — step 3 itself —
and **not** `CategoryEligibilityService`. `TaxonomyModule` states in its own header that it
deliberately does not export that service, because "a module that could read
`category_feature_eligibility` would end up branching on a category inside itself". The registry is
the sanctioned seam: `@Global()`, answers yes or no, and the taxonomy module answers through the hook
it registered.

**The guard is at the controller class**, because Nest runs guards global → controller → route and
`@Requires()` attaches `RequiresGuard` at the route. That is the only ordering guaranteed to write
the field before the pipeline reads it.

### 8. Two vocabularies ship empty, and that is the answer

Feature map §7 gives the Super Admin "highlight definitions" and "API field config" and names not one
value of either. Both are `config` keys defaulting to `[]`:

- **`business.highlight_keys`.** The column, the editor and the `@Requires('highlights')` gate are
  real; nothing is selectable until an administrator writes the list. On a fresh platform the only
  legal write is `[]`.
- **`business.api_fields`.** Nothing is exposed through the Places-style public API P91 builds until
  fields are opted into it — the safe end of a decision about what leaves the platform.

Seeding "Free Wi-Fi" or a field list would be this repository inventing a product decision and then
enforcing it. The same reasoning `CONFIG_KEYS_WITHOUT_DEFAULT` records, applied to a list rather than
a number. **No holiday template is seeded either**, for the same reason: no document in this
repository lists a single public holiday.

The **response-quality badge** is the third placeholder and has a different shape: its thresholds
have a default (`business.response_quality`), and its _inputs_ — reply rate and median reply time —
are P24's business inbox. Until then both are `undefined` and the badge is absent. Not zero, which
would withhold it from everybody; not a hundred, which would award it to everybody.

### 9. Erasure unclaims a listing; it does not delete it

`AUTH-6` erasure over an account that owns a business nulls `owner_user_id` and `claimed_at`, and
deletes the personal half — the contact addresses, evidence, statements and allegations that person
typed into their own submissions, reports and verification requests.

A business listing is a **directory entry about a business**, not personal data about whoever
happened to claim it: other people have reviewed it, saved it and — from P44 — hold event bookings
against it. Deleting it on one individual's request would remove a public record on the strength of a
relationship that erasure is ending anyway. Unclaiming returns it to exactly the state it was in
before that person arrived.

`businesses_owner_fkey` is `ON DELETE SET NULL`, so the row survives even if the contributor never
ran — deliberate redundancy, because `ErasureService` deletes PostgreSQL last and a listing that
vanished because a foreign key cascaded is the one outcome nobody could undo. `ErasureOutcome` gained
an optional `retained` map so the receipt can say "your listings were released, not deleted", which
is precisely what a subject-access response has to be able to say.

## Consequences

- **Every business number is a `config` row.** Twelve new keys, each sourced to a feature-map row and
  each with a stated working default — two of them empty by design.
- **One new permission, and a widened description.** `permission.business.read` is non-mutating, so
  the Read-only Auditor holds it by derivation and §40's Businesses console is readable without also
  being able to approve claims. `permission.business.verify` keeps its key and widens to the queues
  §7 and §8 give the same role, because a second key would be a second role nobody named.
- **One non-Account notification template ships with copy.** `business.submission_verify`, from the
  prompt that fires it. It is **not** transactional — only the Account family is (ADR-016) — so a
  submitter who has muted business email will not receive the link; the refusal is a
  `notification_log` row and the resend endpoint is the recovery. Recorded as PRD §12 question 57.
- **`verifications_decision_check` is stated as `pending ⟺ no decision`**, not as a list of terminal
  statuses. An expired licence keeps the `decided_at` of the approval that granted it, because "who
  approved this, and when" does not stop being true when the document lapses. The integration suite
  caught the first form, which made the expiry sweep impossible.
- **`business_submissions.payload` is not patchable**, by parameter type. A queue in which an
  administrator can edit the request they are deciding is a queue whose audit trail means nothing.
- **`BusinessModule` joins `api-worker.module.ts`.** CLAUDE.md's rule: a module absent from that
  list is a module whose rows survive an erasure, silently.
- **A rebrand or relocation that becomes a new listing closes the old one permanently** rather than
  removing it, so somebody searching for the former name finds out what happened.

## References

- `packages/contracts/src/business-hours.ts`, `business.ts`, `config-keys.ts`
- `apps/api/src/migrations/1789001200000-CreateBusinessTables.ts`
- `apps/api/src/modules/business/` — `README.md`, `category-context.guard.ts`,
  `submissions/submission.service.ts`, `venue/venue.service.ts`
- `packages/contracts/test/business-hours.test.ts`, `business.test.ts`
- `apps/api/test/modules/business/`, `apps/api/test/integration/business.integration.test.ts`
- PRD §12 questions 53–57 · ADR-016 (transactional templates) · ADR-023 (category eligibility) ·
  ADR-019 (the data-rights registry)
