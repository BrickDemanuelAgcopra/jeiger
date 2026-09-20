# `group` module

**PRD areas:** `GRP-1`, `GRP-2`, `GRP-3` · **Implemented by:** P42 · TASK-042
· **Source of truth:** PDD §4 `group`, §5.1 · feature map §10, §31 row 5, §32

Groups, the §10 approval workflow, privacy, membership and the organizer roles.
Discussions, group statistics and organizer reputation (`GRP-4`) arrived with **P50** — see below.

## What P42 filled in, and what was waiting for it

The folder held a README and nothing else from P04 to P42, and six other
prompts built against its absence. Each of these was shipped with a note saying
"P42":

| Seam                                                | Behaviour without this module                        | Opened by |
| --------------------------------------------------- | ---------------------------------------------------- | --------- |
| `SearchDocumentRegistry`'s `group` index            | logged "No document source" once, maintained nothing | P21       |
| `MEDIA_OWNER_TYPES`' `group` entry                  | 403 on every upload                                  | P17       |
| `POLICY_SCAN`'s second caller                       | a port with one user                                 | P25       |
| `ModerationQueueRegistry`                           | half of §31 row 5's board                            | P25       |
| `DELEGATED_ACTIONS`' `suspend_group`, `close_group` | _recorded and never carried out_                     | P25       |
| `group.updated`                                     | a CDC subscription with no publisher                 | P21       |

## Layout

| Folder        | What lives there                                                                          |
| ------------- | ----------------------------------------------------------------------------------------- |
| `listing/`    | the aggregate: create, edit, topics, privacy, close/restore/delete, transfer              |
| `approval/`   | §10's queue — the state machine, the policy scan, duplicate detection, §31's board tile   |
| `membership/` | join/leave, the pending queue, questions and answers, remove/ban/reinstate, custom titles |
| `activity/`   | §10's "member activity", as a scoped read of `admin_audit`                                |
| `search/`     | `group_index`                                                                             |
| `media/`      | the `group` media owner — the cover and the albums                                        |
| `trust/`      | the `trust.action` consumer for `suspend_group` and `close_group`                         |

## The eight decisions worth knowing before changing anything here

### 1. Approval is a **status**, not a submissions table

`business_submissions` is a table because feature map §8 has _seven kinds_ of
submission over one listing. §10 has one: a group is created, a reviewer
approves or rejects it. So `groups.status` **is** the queue, the machine is
`GROUP_STATUS_TRANSITIONS` in `@jeiger/contracts`, and the reviewer's evidence
sits on the row being decided rather than a join away from it.

`GroupService.setStatus` is the only door. Close, restore, delete, suspend and
the approval decision all arrive there and are all checked against the table.

### 2. The three annotations refuse **nothing**

§10 lists the policy scan, duplicate detection and flagged keywords beside
"reviewer notes" — all four are things a queue item carries. So a submission is
scanned, scored, annotated and created. `GroupDuplicateThresholds` has no
`autoRejectScore` at all, unlike `business.duplicate_thresholds`: a duplicate
business listing is a directory error, and two similarly named running clubs in
one city are two running clubs.

"Flagged keywords" is **not implemented here.** `moderation.prohibited_terms` is
read by `PolicyScanService`, so one wordlist serves both queues; a scanner in
this module would give the platform two answers to "is this word allowed".

### 3. Privacy narrows once, in three layers

§10 calls the change to private permanent. `GroupService.setPrivacy` refuses the
transition, `groups_privacy_lock_check` refuses the row, and
`groupVisibilityFor` decides who sees what. Three layers for one rule because
the consequence of getting it wrong is a private group's member list becoming
public.

**A private group is deleted from `group_index`, not hidden in it.**
`searchable: false` exists for a source with a privileged reader (P65's
`people_index`); a private group has none.

### 4. Creating a group is an **organizer** capability, and that has consequences

`POST /groups` carries `@Requires('groups.max')`. That key is
`{kind: 'limit', audience: ['organizer']}` and PDD §6 step 4 resolves plans by
`Principal.userType`, so **a `consumer` account is refused with reason `plan`**
whatever an administrator puts in the matrix. That matches §10, whose Consumer
column for "Create group" is "Join, browse".

Two things follow, and both are written down rather than left to be discovered:

- `defaultPlanSlug('organizer')` is `undefined` and `entitlements` ships empty,
  so **`groups.max` must be granted on an organizer plan before anybody can
  create a group at all**. PRD §12 carries the question of whether the organizer
  audience needs a default free tier.
- The static sweep in `test/infra/staging-seed.test.ts` asserts the audience, so
  the q216 trap cannot recur silently on this surface.

### 5. One row per person per group, for the life of the relationship

Leaving sets `left`, being removed sets `removed`, being banned sets `banned`,
and rejoining updates the same row. A `DELETE` on leave would let somebody shed
a ban by walking out and knocking again. `member_count` moves on the `active`
boundary and is computed from the _previous_ status, which is what makes every
path idempotent.

### 6. An organizer is a `user_roles` row

The same person can be Co-Organizer of one group and Event Host of another,
which is what a scoped grant says. Assigning is `permission.group.roles`, which
P42 added to the catalogue and which — because `group.primary_organizer`'s
permission list is _derived_ — only the Primary Organizer holds. A
Co-Organizer who could assign roles could assign themselves a stronger one.

`group.primary_organizer` may not be granted through the organizers route:
there is exactly one, and moving it is `permission.group.transfer`.

### 7. "Member activity" is `admin_audit`, read scoped

`TASK-033` made the same call for businesses and gave the reason: a second
append-only table for one question would mean "who changed this?" has two
answers that can disagree. `GroupActivityService` assembles the exact
`(entity_type, entity_id)` pairs belonging to one group and asks for those.

### 8. Erasure **releases** a group rather than deleting it

A group is a community with other people in it. Deleting somebody's account must
not delete the walking club forty people belong to — so memberships go and the
`groups` row survives with `primary_organizer_id` set to null, reported under
`retained`. The recovery is `POST /admin/groups/:groupId/transfer`, §10's "force
transfer".

## Discussions, statistics and reputation (P50)

`GRP-4`, `SOC-4`; ADR-058; PRD §12 q283–298.

| Folder         | What lives there                                                                                                                                                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `discussions/` | `/groups/:groupId/discussions` (board, post, reply, like, follow, report, lock, remove), `/groups/:groupId/discussion-replies/:replyId`, `/groups/:groupId/discussion-reports`; the `trust.action remove_content` listener; data rights                                              |
| `signals/`     | `GroupSignalRegistry` — what `event` and `rsvp` tell this module about a group and an organizer. **A source that throws aborts the refresh.**                                                                                                                                        |
| `insights/`    | `group_statistics` (`GET /groups/:groupId/statistics`, `permission.group.analytics`), `organizer_reputation` (`/organizers/featured`, `/organizers/:userId/recognition`, `/admin/organizers/…`), and `GroupJobsModule` — the `group-insights` worker, imported by `api-worker` alone |

- **Taking part needs membership** (or running the group), an approved group and `group.discussions_enabled`;
  a private group hiding `discussions` 404s them to outsiders. **Moderating is
  `permission.discussion.moderate` at the group**; a locked discussion takes replies from moderators only.
- **Reports go to Trust & Safety first** (`TRUST_REPORTS`), then into `group_discussion_reports` with the case id.
- **The score and the recognitions are `@jeiger/contracts`' pure functions**; the badge is set through
  profile's `EARNED_BADGES`; an administrator's suppression is a column the nightly upsert never writes.
- Exports added: `GroupSignalRegistry` (for `event` and `rsvp`), and the two services `GroupJobsModule` runs.

## The reads P51 added for the UI

`GRP-1`..`GRP-4`; ADR-059; PRD §12 q299–304. None mutates.

| Route                                        | What it answers                                                                                                              |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `GET /me/groups` (`me-groups.controller.ts`) | groups the caller holds a group-scoped role at, with permissions resolved **at each group** — the organizer console's source |
| `GET /groups/:groupId/members/me`            | relation plus the caller's membership row, so a pending request is told from never having asked                              |
| `displayName` on every member                | `PROFILE_NAMES`, batched per page (`GroupMembershipService.namesOf`)                                                         |
| `hiddenSections` on `GroupResponse`          | the configured hide options, **organizer relation only**                                                                     |

A group's events are `GET /groups/:groupId/events`, served by `modules/event`, which owns the table.

## Branding and sponsors (`PAGE-1`, P82 · TASK-082a and TASK-082b; ADR-090)

> **The public read carries both, and an organizer reading their own group gets the row.**
> `GET /groups/:idOrSlug` sends `logoMediaId`, `websiteUrl`, `sponsors` and `upgrades`, resolved by
> `GroupUpgradesService` on the **primary organizer's** plan — a visitor bought nothing. An organizer is
> sent the stored columns whatever the plan says (the `hiddenSections` arrangement), because a console
> otherwise cannot tell "not included at the moment" from "never uploaded one".
>
> The sponsor strip is on that projection rather than on `GET /groups/:idOrSlug/sponsors`, which would
> have **shadowed** the organizer's own route of the same shape (PRD §12 q550).

`sponsors/` is §25 rows 4 and 5.

- **`can('branding')` adds two fields**, the logo and the website. The name, description, cover
  (§25's "header") and social links are P42's and are **not** gated — a group with no plan still has
  a name.
- **A sponsor ships `pending` and shows nobody** until an administrator approves it, and editing the
  name, the logo or the link returns an approved row to the queue: a logo on a page other people's
  members read needs a second reader, and an approved row must not quietly become a different
  sponsor. A business post, on its author's own page, needs none of this.
- **`network` is catalogued and unreachable** until `NET-1` (TASK-101); `global` is admin-only.
- **The link goes through `isProductUrlAllowed`** against `sponsor.url_policy` — one URL
  implementation, two policies (ADR-027's argument).
- **`/admin/sponsors` lives here**, not beside `/admin/business-posts`, because `sponsors` is this
  module's table; `composition-roots.test.ts` refused it in the business module.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder. Other modules reach it through an exported
  **service interface** or a **domain event**; today it exports **nothing at
  all**, because nothing injects anything from here yet. P43's event engine will
  want "does this group exist and may this person publish an event in it" — that
  is when `GroupService` goes on the export list, not before.
- This module reads no other module's tables. Topics are `TopicService`, the
  category is `CategoryService`, the place is `LocationService`, the photo count
  is `MEDIA_LOOKUP`, the display name is `PROFILE_NAMES` (added to
  `ProfileModule` by P42), the roles are `RbacService`.
- `POLICY_SCAN` and `ModerationQueueRegistry` are injected **`@Optional()`**,
  because `TrustModule` is absent from the `indexer` deployable and this module
  is in it.
- Every mutating endpoint carries `@Requires('<feature.key>')` **or**
  `@RequiresPermission(…, { scopeParam: 'groupId' })`. The two exceptions —
  joining and leaving — are waived as `universal` in
  `test/requires-sweep.e2e.test.ts`.
- Product rules belong in the `config` table (`group.*` in
  `packages/contracts/src/config-keys.ts`), never as constants here. The two
  constants in `group.constants.ts` are engineering ceilings, not product rules.

## Composition roots

`GroupModule` is imported by **three** of the four, and each for its own reason:

| Root                   | Why                                                                                    |
| ---------------------- | -------------------------------------------------------------------------------------- |
| `app.module.ts`        | the routes                                                                             |
| `api-worker.module.ts` | `GroupDataRightsContributor` (erasure) and `GroupEnforcementListener` (`trust.action`) |
| `indexer.module.ts`    | `GroupSearchContributor` — a module absent here is one whose rows are never indexed    |

`notification-worker` does not import it: it triggers nothing and holds no rows.
