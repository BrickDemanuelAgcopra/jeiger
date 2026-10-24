- [x] TASK-087b · 2026-09-24 · EVT-10 · **Event templates (Pro)** — `EVT-10`'s second feature,
      feature map §11 row 13 and §27 row 2, plus §40's Events ▸ Templates.

  **The specification is eleven words, so most of the work was deciding what not to invent.**
  `| Event templates (Pro) | — | Create/apply | Template versioning, availability | M |` is all
  §11 says; §27 adds "Pro event templates" beside a form builder that is `NET-1`'s; PDD says
  nothing. What existed was a **catalogue entry and nothing else** — `template` in `EVENT_TYPES`,
  an `EVENT_TYPE_RULES` row pairing `event.create.template` with the `event_templates` flag, the
  `events_type_check` CHECK and a seeded `event_type_rules` row, and no table, entity, service,
  route or DTO anywhere.

  **A value in a kind catalogue turned out not to be a kind.** `template` is a **capability
  name**: `EVENT_TYPE_RULES` is where the feature key and the flag are paired, which is what
  `/admin/events/rules` reads and what an auditor reads out of `event_type_rules`. Leaving
  `events.type` able to hold it was not harmless — `eventTypeTakesRsvps` admits every kind but
  `date` and `meetup`, so a `template` row would have been **an event with a capacity, a waitlist
  and a check-in door, and no start**. `CREATABLE_EVENT_TYPES` is `EVENT_TYPES` without it, and is
  now three things: the new table's `produces_type` CHECK, the **re-created** `events_type_check`,
  and the list `RSVP_EVENT_TYPES` is derived from. Narrowing a catalogue-built CHECK needs its own
  migration for the reason widening one does (P75): a constraint is written once, and every test
  database is fresh, so a catalogue edit alone would give a new database the narrow rule and every
  older one the wide. `psql` against the four-day-old local database confirms the re-add took.

  **The body a template holds is exactly what `POST /events/:id/copy` carries.** That route's own
  summary — _"Kind, format, place, themes and hosts are copied; participants and the date are
  not"_ — is already this repository's answer to "what carries over from one event to the next",
  decided at P43. So nothing about what a blueprint may hold is a new decision. Two deliberate
  differences: the kind is a **column** (the apply route resolves a key before it parses
  anything), and the group is **not** in the body (a live event's `group_id` exists; a blueprint
  saved in March names a group the organizer may have left). No meeting link, for the reason
  `copy` leaves one behind. `eventTemplateEventFields` **drops every null** rather than passing it
  through, because `CreateEventInput` spells absence `?:` and `create` branches on
  `!== undefined` to decide whether to verify a venue at all.

  **Versioning is a table, because nothing else here keeps the bodies.**
  `notification_templates` has a version **counter** and no history, and its entity's argument is
  right: `CFG-2` already writes an `admin_audit` row carrying `before` and `after` for every
  administrator's edit, and _"a second table would be a copy of it that can disagree with it"_.
  That does not reach here — an event template is edited by the **organizer**, which writes no
  audit row and should not, so a counter alone would name bodies nobody could read. `ai_prompts`
  is the precedent that applies. `version` is a **sequence on the parent bumped under the row
  lock** (P58), never a count of children, through a CTE (P50); two concurrent saves get 2 and 3,
  asserted against a real PostgreSQL.

  **Applying asks twice.** The route gates on `event.create.template` — "may I use blueprints",
  and through the flag's `gates`, the flag as well. That is not "may I run a fundraiser", so the
  produced kind's own key is asked **service-side, before anything is locked**, with the
  pipeline's own reason. A live walk proved it: with `event.create.fundraising` revoked, applying
  a fundraising blueprint answered `403 {"featureKey":"event.create.fundraising","reason":"plan"}`
  while the route's own gate had let the request through. A template is a set of saved answers,
  never a set of saved permissions — the `create` that follows re-verifies the venue, the themes,
  the topics, the group and the text limits against today.

  **The full `test:integration` caught an optimisation added after the targeted run was green.**
  `currentVersionsOf` reads a page's bodies in one query instead of one per row, and the obvious
  expression for "these (template, version) pairs" — `WHERE (template_id, version) IN
(:...pairs)` — cannot be bound: TypeORM expands an array of arrays into an anonymous composite
  and node-postgres answers `input of anonymous composite types is not implemented`. 62 of 63
  files passed; the failing one was this task's own. It joins against
  `unnest($1::uuid[], $2::int[])` now, the arrangement `upsertEventTypeRules` already had. P57's
  "run it at a gate that does not need it" rule, earning its keep on an optimisation rather than
  on a feature.

  **What a live `api-core` showed that no gate could — the sixth consecutive prompt.**
  `POST /events {"type":"template"}` answered **500**: `CreateEventDto` still validated against
  `EVENT_TYPES`, so the body passed the DTO, reached PostgreSQL and met the constraint this task
  had just narrowed. Before that migration it was worse — a 201 creating the dateless RSVP-taking
  event above. `CreateEventDto` and `CopyEventDto` now name `CREATABLE_EVENT_TYPES` and the answer
  is a 400 with a field error; `event-templates.test.ts` reads the class-validator metadata off
  both DTOs so it cannot regress. The walk also showed an operational fact worth writing down: the
  flags, RBAC and entitlement caches are **Redis**, so a restart does not clear them — a row
  flipped with `psql` skips the `DEL` that `/admin/flags` does, and the guard serves the old
  answer for the whole TTL while `/flags/evaluate` says the opposite.

  **One failure was this task's and did not look it.** `apps/web`'s
  _"resends a warned message as the same attempt"_ passes alone and timed out twice under the
  whole-repo `pnpm test`; `HEAD` passed the same run. It allows three `{ timeout: 5_000 }` waits
  inside Vitest's **5 000 ms** default `testTimeout`, so it could only ever pass by being fast —
  and one more module in the `@jeiger/contracts` barrel every web test imports moved it across
  the line. Given the third argument its own waits imply (20 s), green. Proving it was this
  branch's cost two full-suite runs and is exactly what CLAUDE.md's "stash and re-run against the
  committed build" rule is for; the first stash run passing was luck, not evidence.

  **§40's console is read-only and not an Events list.** Its five siblings are one list under
  different filters (P55); a blueprint has no date, no status and its own tables. "Versioning" is
  the table and the row's own page, where the bodies are; "availability" is a flag, an entitlement
  and a config row, each edited on the console that owns it, so the API resolves all three and the
  console **explains** them (P54). "Used" counts events that still exist and shows a **dash**, not
  a zero, where nobody has applied one (P85e).

  **No consumer or organizer surface.** §11's "Create/apply" column has no screen, which is
  recorded as PRD §12 q664 rather than guessed at — TASK-087e names the other surfaces and not
  this one.

  **Files.** `packages/contracts/src/{event-templates(new),event,rsvp,config-keys,index}.ts`,
  `packages/contracts/test/event-templates.test.ts` (new);
  `apps/api/src/migrations/1789007400000-CreateEventTemplates.ts` (new);
  `apps/api/src/modules/event/templates/{event-template.store,event-template.service,me-event-templates.controller}.ts`
  (new), `.../event/entities/event-template.entity.ts` (new),
  `.../event/dto/{event-template.dto(new),event.dto}.ts`,
  `.../event/{admin-events.controller,event.constants,event.module,README}.*`,
  `.../event/gating/event-capabilities.service.ts`,
  `.../event/drafts/event-draft-data-rights.contributor.ts`,
  `apps/api/src/infra/database/entity-registry.ts`;
  `apps/api/test/{requires-sweep.e2e.test.ts,quality/check-catalogues.snapshot.json,contract/openapi-surface.json}`,
  `apps/api/test/modules/event/{event-templates(new),admin-events,event-drafts,event-seams}.test.ts`,
  `apps/api/test/integration/event-templates.integration.test.ts` (new);
  `apps/admin/src/app/(admin)/events/templates/{page,[templateId]/page}.tsx` (new),
  `apps/admin/src/lib/{nav,server/community}.ts`, `apps/admin/test/unit/{nav,community}.test.ts`;
  `apps/web/test/unit/message-extras.test.tsx`;
  `docs/adr/ADR-107-event-templates.md` (new), PDD §5.2/§21, PRD §12 q664–q667, feature map
  §11/§27, `CLAUDE.md`, `Pending_Tasks.md`.

  **Verification.** `pnpm format:check` and `pnpm turbo run lint typecheck` green across all 23
  tasks — and all three were green at the session's **first** command too, so the diff is what
  they measure. `pnpm test`: **11,981 passed, 1 skipped, 0 failed** across 13 tasks
  (`api` 8,222 over 439 files; `contracts` 2,300; `web` 502; `admin` 332; `business` 271;
  `ui` 296; `config` 68; `game` 49). New unit coverage: **27** in
  `test/modules/event/event-templates.test.ts` (the gates read off the shipped decorators, the
  double gate through the **real** `RequiresGuard`, `EntitlementResolver` and flag catalogue, the
  version sequence, the cap, the 404s, the DTO metadata) and **22** in
  `packages/contracts/test/event-templates.test.ts`. The four repo-wide sweeps ran over the
  shipped router: `requires-sweep` failed until `PUT` and `DELETE` were waived `universal` with a
  reason, and `openapi-surface.json` gained five paths and **changed none**.
  `pnpm --filter api test:integration` against Testcontainers: **1,097 passed, 6 skipped** over 63
  files, the one failure being this task's own `currentVersionsOf` (above), and
  `event-templates.integration.test.ts` **24 passed** on the re-run against the fixed source — the
  narrowed `events_type_check` refusing `template` and admitting all seven creatable kinds, the
  two immutability constraints, two concurrent saves ending at 2 and 3 with two distinct bodies,
  the composite foreign key, the three cascades and the `down()` widening the CHECK again.
  Walked end to end against a live `api-core` on a four-day-old
  local database — the refusal chain in order (401 → `flag` → 201), three versions with the old
  bodies still readable, apply producing a `standard` draft carrying v3's title and duration,
  `event_template_applications` naming version 3, the double gate refusing `plan`, every door to
  somebody else's template a 404, `POST /events {"type":"template"}` a 400, the admin list and
  detail with `availability` resolved and no body on the list, and `DELETE` cascading versions and
  applications while leaving the event it made standing.
