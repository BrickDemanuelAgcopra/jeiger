# ADR-050 — A group's approval is a status rather than a queue table, its URL is chosen rather than derived, and privacy narrows exactly once

- **Status:** Accepted
- **Date:** 2026-09-13
- **Task:** P42 · TASK-042
- **Refs:** PRD `GRP-1`, `GRP-2`, `GRP-3` · feature map §10, §31 row 5, §32
  (Events family), §38, §40 · PDD §4 `group`, §5.1, §6, §11 ·
  ADR-026 (business listings, released not deleted) · ADR-027
  (`product.url_policy`) · ADR-032 (the policy scan) · PRD §12 questions 216,
  219–222 · `apps/api/src/modules/group/README.md`

## Context

`modules/group` had been an empty folder with a README since P04, and six other
prompts had built against its absence: `group_index` had a mapping and a CDC
subscription with no source (P21), `MEDIA_OWNER_TYPES` carried an unclaimed
`group` entry that 403'd every upload (P17), `POLICY_SCAN`'s own header named
"`group` approvals (P42)" as its second caller (P25), `ModerationQueueRegistry`
was rendering half of §31 row 5's board, and `DELEGATED_ACTIONS` listed
`suspend_group` and `close_group` as actions that were — in its own words —
"recorded and never carried out".

Feature map §10 is eight rows. Five of them are P42's; discussions, group
statistics and organizer reputation are `GRP-4` and belong to P50.

## Decision

### 1. Approval is a **status on `groups`**, not a submissions table

`business_submissions` exists because feature map §8 has _seven kinds_ of
submission over one listing — add, claim, transfer, relinquish, name change,
rebrand, relocation — and seven tables would be one state machine copied seven
times with an operator visiting seven queues. §10 has **one** kind: a group is
created, a reviewer approves or rejects it.

So `groups.status` is the queue. The machine — `GROUP_STATUS_TRANSITIONS` and
`canTransitionGroup` in `@jeiger/contracts` — ships as data, and the reviewer's
evidence (`decision_note`, `duplicate_of_id`, `duplicate_score`,
`policy_findings_json`) sits on the row being decided rather than a join away
from it. `GroupService.setStatus` is the only door onto it, so close, restore,
delete, suspend and the approval decision are five verbs over one table rather
than five places the machine is expressed.

**`rejected` and `deleted` are terminal.** Reversing a rejection would leave a
decision note attached to a group that is now live and may have been edited
since; reversing a delete would resurrect a URL somebody was told was gone. Both
are "create a new group", which is one row rather than an audit trail nobody can
read.

### 2. The three annotations refuse nothing, and one of them lives in `trust`

§10 lists "policy scan, duplicate detection, flagged keywords" beside "reviewer
notes". All four are things a _queue item_ carries, so a submission is scanned,
scored, annotated and created. `GroupDuplicateThresholds` therefore has no
`autoRejectScore` — the one deliberate difference from
`business.duplicate_thresholds`, and the reason is in the entities: a duplicate
business listing is a directory error, and two similarly named running clubs in
one city are two running clubs.

**Flagged keywords went into `PolicyScanService`, not into `modules/group`.**
P25 wrote that `prohibited_term` was "deliberately not produced" because "a
wordlist is a _policy_ document that differs by jurisdiction, brand and
language". That argument is about the _contents_ of the list and it still
stands: `moderation.prohibited_terms` ships **empty**, and until an
administrator writes a term the rule finds nothing. What P42 added is the
mechanism, because the alternative — a second wordlist scanner inside
`modules/group` — would leave the business submission queue without one and give
the platform two answers to "is this word allowed".

The matching is case-insensitive on a word boundary, so `scam` does not flag
Scampston, and every term is escaped: an administrator writing `get-rich` must
not produce a `SyntaxError` that takes the whole scan down. (`\-` is an invalid
escape under the `u` flag. The unit test found it.)

### 3. A group's URL is **chosen**, so the service validates rather than derives

`BusinessService.uniqueSlug` derives a slug from the name and appends a number
on collision, which is right because nobody ever types a business URL. §10 gives
a group a "custom URL", so `GroupService` validates the organizer's choice
against `group.slug_rules` — shape, length, reserved list — and **refuses a
collision** instead of silently producing `berlin-bouldering-2`. Somebody who
asked for a URL and got a different one would put the first in their flyer.

Only the _derived_ fallback, for a create form that did not ask, takes a suffix.

`reserved` ships empty, for the reason `blockedHosts` and
`business.highlight_keys` each record: which names the platform keeps for itself
is an editorial decision no document has made. The gate is real; the list is an
administrator's.

### 4. Privacy narrows once, and a private group leaves the index entirely

§10 calls the change to private permanent. Three layers enforce it, because the
consequence of a bug is a private group's member list becoming public:
`GroupService.setPrivacy` refuses the transition, `groups_privacy_lock_check`
refuses the row, and `groupVisibilityFor` — one pure function, asked by the
detail route, the member directory, the media contributor and the search
contributor — decides who sees what.

The hide options may change in either direction. They are the _settings_ of
privacy, not privacy itself, and §10 makes only the public→private step
permanent.

**`indexable` means approved _and_ public**, and the search contributor answers
`null` — delete the document — for anything else. `SearchDocument.searchable`
exists for a source that wants to keep a document available to a privileged
reader (P65's `people_index` is the case it was written for); a private group has
no such reader, so a `searchable: false` document would be a copy of its name and
description sitting in OpenSearch one forgotten filter away from being public.

### 5. Creating a group is an organizer capability, with two consequences worth writing down

`POST /groups` carries `@Requires('groups.max')`, the `limit`-kind key P03
catalogued. The count happens inside the transaction that inserts, reading the
ceiling off the guard's own decision with `@Entitlement()` — the
`masonry.featured.buy` shape exactly.

`groups.max` is `audience: ['organizer']`, and PDD §6 step 4 resolves plans by
`Principal.userType`. **A `consumer` account is therefore refused with reason
`plan`, whatever an administrator puts in the matrix.** That matches §10, whose
Consumer column for "Create group" reads "Join, browse" — but it is the same
class of trap PRD §12 q216 records, which said in as many words that "the same
class exists for `group` and `network` scopes once P42 and P27 add scoped
routes". So the static sweep in `staging-seed.test.ts` was extended to cover it.

The second consequence is sharper: `defaultPlanSlug('organizer')` is `undefined`
and `entitlements` ships empty, so `groups.max` must be granted on an organizer
plan before anybody can create a group at all. PRD §12 q219 carries it.

### 6. One permission was added: `permission.group.roles`

§10's Roles row gives the Business/Organizer column the verb "Assign" and names
no key for it. `permission.group.edit` is explicitly the group's _content_ (name,
description, cover, location, topics, category, links) and
`permission.membership.manage` is explicitly its _members_ — neither covers
making somebody a Co-Organizer.

Adding it to `groupPermissions` grants it to `group.primary_organizer` and to
nobody else, because that role's permission list is _derived_ from the array
while every other group role carries an explicit one. That is the intended
reading of §10's ladder and it closes the escalation an "assign" verb invites: a
Co-Organizer who could assign roles could assign themselves a stronger one.

`group.primary_organizer` is absent from `ASSIGNABLE_GROUP_ROLES`. There is
exactly one, and moving it is `permission.group.transfer` — a different decision
with a different audit entry that also moves `groups.primary_organizer_id`.

### 7. One row per person per group, for the life of the relationship

`removed` and `banned` are two states rather than a flag, because §10 asks for
three verbs and they differ in exactly one way: a removed person may ask to join
again and a banned one may not. `left` is separate from `removed` so a directory
can tell somebody who walked from somebody who was shown the door.

**A `DELETE` on leave would let somebody shed a ban by walking out and knocking
again**, so leaving updates the row. `member_count` moves only on the `active`
boundary and is computed from the _previous_ status rather than from the verb,
which is what makes a redelivered approval, a double-tapped leave and a ban
applied to somebody already removed each move it exactly once or not at all.

### 8. A transfer grants before it revokes

`RbacService.grant` and `revoke` each open a transaction of their own to write
their `admin_audit` row and invalidate the RBAC cache after committing — the
arrangement `SubmissionService.grantOwner` records and the reason it calls them
as their own unit. Given that the three steps cannot be atomic, the ordering
picks which failure is survivable: **grant-then-revoke leaves two Primary
Organizers if the middle step fails, and revoke-then-grant would leave none.**
Two is visible on the group's own organizer list and fixable in one call; none is
a group nobody can administer.

The same reasoning governs create: the group commits, then the creator is
granted. A grant that fails leaves a group an administrator can force-transfer,
which is better than a create that rolled back and lost the work.

### 9. Erasure releases a group; it does not delete it

A group is a community with other people in it. `GroupDataRightsContributor`
deletes the person's memberships — a membership names an account, records what
they typed on a join form and says when they were last active, which is personal
data — and _releases_ the groups they ran, reporting them under
`ErasureOutcome.retained`. The distinction was added in P19 for business
listings (ADR-026) and this is its second user.

An ownerless approved group stays live, because its members did not leave. The
recovery is `POST /admin/groups/:groupId/transfer`.

### 10. One new port on `ProfileModule`: `PROFILE_NAMES`

`events.join_request` says "{{requesterName}} asked to join {{groupName}}", and
the alternative — "Someone asked to join" — is a notification an organizer cannot
act on without opening the queue to find out who. `profiles.display_name` is
`modules/profile`'s column, so the answer comes through a narrow port: names
only, batched, no viewer. The argument `MESSAGING_POLICY` and `PEOPLE_DISCOVERY`
each make.

The photo requirement needed no new port — `MEDIA_LOOKUP.countFor('profile', …)`
is the same question `ProfileCompletionService` already asks. **It fails
closed**: a group that asked for faces should not admit somebody during a media
outage.

## Consequences

- **Six seams stop answering "nothing".** `group_index` is maintained, group
  media uploads work, §31's board shows both queues, and `suspend_group` finally
  suspends something.
- **`modules/group` exports nothing.** Every arrow points outward — it registers
  into other modules' registries and consumes their ports — so it needs no
  `@Global()` and no import line anywhere. P43 will add `GroupService` to the
  export list when it has a caller.
- **`PolicyScanService` gained a `ConfigStore` dependency.** Its callers are
  unchanged (`context` is optional), and its unit tests supply a four-line fake.
- **`GroupModule` is in three composition roots**, and each would fail silently
  without it: no routes, no erasure, no index.
- **Five questions go to PRD §12** (219–222 plus the group half of 216): the
  organizer default plan, the Read-only Auditor and the admin Groups console,
  whether removing a member should revoke their organizer role, and whether an
  outgoing Primary Organizer should be demoted rather than left with nothing.
