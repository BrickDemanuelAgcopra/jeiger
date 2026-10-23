- [x] TASK-043 · 2026-09-13 · PRD EVT-1, EVT-2, EVT-3, EVT-5, EVT-6, HOME-4 · Feature map §11, §29, §32 · PDD §5.2 `events`/`event_themes`/`event_participants`, §6, §7 step 5, §8.1, §11, §21 · ADR-051 · PRD §12 q223–227 (new) · **`modules/event` grows from P23's draft slice into the event aggregate.** It now has:
  - event kinds, each individually flagged and entitlement-gated;
  - create, edit, publish, cancel, archive, restore, delete and copy;
  - themes, hosts and speakers;
  - participants with sealed contacts;
  - the four calendar lists;
  - draft conversion;
  - `event_index` with a source.

  **Decisions the user made**

  1. The prompt's thirteen non-exclusive "types" became **one kind plus a `format` column and an `is_paid` column**. The kinds are `standard | meetup | date | network | fundraising | template | community | elite_only`.
  2. Publication is a **separate `status` column**, leaving PDD §8.1's `state` for P45/P46.

  **Acceptance, and where each criterion is proven**

  **Type gating via flags/entitlements.** `test/modules/event/event-type-gate.test.ts` (26 tests):
  - The body selector resolves `event.create.<type>` for all eight kinds and never picks a key outside its `anyOf`.
  - It uses a **real `RequiresGuard` and a real `EntitlementResolver`**, whose flag step reads the real catalogue (`flagsGating`). Each flagged kind is refused with `flag` until its flag is on.
  - A flag-free kind is refused with `plan`, and one kind's grant never opens another.
  - Online, hybrid and paid events are refused by `EventCapabilities` with the pipeline's own reason.

  **Theme max.** `event-lifecycle.test.ts`:
  - Exactly `event.max_theme_products` products are accepted, and one more is refused with `too_many`. The limit is read from config (override 3).
  - A duplicate product, and a product that is no longer public, are both refused.

  **Participant cap and anti-spam.** `event-participants.test.ts`:
  - The cap is accepted exactly, one more is refused with `too_many`, and the value comes from config.
  - The per-organizer daily throttle counts across events and is keyed by organizer plus UTC day. It **fails closed** on a Redis error.
  - A duplicate contact is refused with `duplicate_participant`, and the contact never appears in the audit row.

  `event.integration.test.ts` adds the database half:
  - Two concurrent adds against a cap of 1 end with one row (`FOR UPDATE`).
  - The three partial unique indexes raise `23505`.

  **Draft from product carries theme.** `event-lifecycle.test.ts`:
  - `create({draftId})` writes the draft's themes, venue, category, currency and provenance, and stamps the draft.
  - A lost race makes no second event.
  - An event made from a product card cannot join a group.

  `event.integration.test.ts`: `markConverted` succeeds for exactly one of two concurrent transactions.

  **Index update.** `event-search.contributor.test.ts`:
  - A published, upcoming, standalone or public-group event becomes a document with `startsAt`, `endsAt`, `startsAtLocalMinutes` and `format`.
  - These become `null` (deleted from the index): a draft, a cancelled, archived or ended event, a `date` or `elite_only` event, and an event in a private or unapproved group.
  - `EventEvents` emits `event.published`, `event.updated` and `event.cancelled`, and `SearchCdcConsumer` reindexes `event` on all three.

  **Verification (executed)**

  ```
  $ pnpm lint                         Tasks: 10 successful, 10 total
  $ pnpm typecheck                    Tasks: 13 successful, 13 total
  $ pnpm test                         Tasks: 13 successful, 13 total
      contracts 47 files / 1082 passed · api 277 files / 5333 passed, 1 skipped
      config 67 · ui 278 · web 203 · admin 210 · business 148
    after the final controller and branch suites: api 5354 passed, 1 skipped (event tests 172)
  $ vitest run test/integration/{event,group,migrations}.integration.test.ts
      Test Files 3 passed · Tests 55 passed (event 20) · Testcontainers PostGIS 16-3.5, pinned digest
  $ vitest run --project unit --coverage   (api, unit project only)
      Statements 82.8% · Branches 74.96% · Functions 80.32% · Lines 84.01%
  $ UPDATE_OPENAPI_SNAPSHOT=1 vitest run test/contract   16 passed, digest regenerated
  $ prettier --check <changed files>  All matched files use Prettier code style!
  ```

  The sweeps pass with the new routes:
  - `requires-sweep.e2e.test.ts`: edit, cancel, archive, restore and delete, plus participant add and remove, are waived as `universal` and authorised by `EventAccess.loadEditable`.
  - `composition-roots.test.ts`.
  - The OpenAPI contract: the 501 AI route now documents a success response.
  - `seed-and-dto.test.ts`: merges `EVENT_COPY`, and adds a render test for `events.new_event`.

  **Integration caveat.** The shared integration harness starts PostgreSQL, Redis, Cassandra, OpenSearch, Mailpit and MinIO together.
  - OpenSearch never became healthy while `jeiger-k3s` was running (two attempts), and stopping k3s was not permitted in this session.
  - The three PostgreSQL-only files therefore ran through a temporary Vitest config that starts **only** the pinned PostGIS container, with `fileParallelism: false` as in the real project. That config was deleted afterwards.
  - The whole `test:integration` project and the combined `test:cov` floor (unit + integration, which is what CI enforces) were **not** run locally.
  - The unit-only branch figure above is below 80%. That is expected for the unit project alone, because stores are covered by integration tests. CI's `pnpm test:cov` is the gate for the combined number.

  **Files touched**

  - **New — contracts (1):** `test/event-aggregate.test.ts`.
  - **New — api:**
    - Migration `1789002500000-CreateEventTables.ts`.
    - `modules/event/`: `{event.store,event.events,event.constants,event-errors,events.controller,event-participants.controller,me-events.controller}.ts`, `entities/{event,event-children}.entity.ts`, `access/event-access.service.ts`, `gating/event-capabilities.service.ts`, `lifecycle/event.service.ts`, `participants/{event-participant.service,invite-throttle}.ts`, `calendar/event-calendar.service.ts`, `search/event-search.contributor.ts`, `registrations/event-registrations.ts`, `ai/event-ai-drafter.ts`, `seed/event-type-rule-defaults.ts`, `dto/{event,event-response}.dto.ts`.
    - `modules/identity/crypto/contact-vault.{port,service}.ts`, `modules/group/group-events.{port,provider}.ts`, `modules/notification/seed/event-copy.ts`.
  - **New — tests:** `test/modules/event/{event-type-gate,event-lifecycle,event-participants,event-search.contributor,event-seams,event.controllers}.test.ts`, `support/event-fakes.ts`; `test/integration/event.integration.test.ts`.
  - **New — docs:** `docs/adr/ADR-051-event-core.md`.
  - **Amended — contracts:**
    - `event.ts`: kinds, rules, statuses, transitions, participant and host schemas, calendar lists; draft `venueBusinessId` and `matchId`.
    - `feature-keys.ts`: 6 `event.create.*` keys.
    - `flag-keys.ts`: `network_events`, `event_templates`, `community_events`, `elite_events`; `fundraising` now gates `event.create.fundraising`.
    - `config-keys.ts`: 10 `event.*` limits.
    - `domain-events.ts`: `event.updated`.
    - `notification-templates.ts`: `events.new_event` variables.
    - Tests for the catalogues.
  - **Amended — api:**
    - `event.module.ts`.
    - The drafts slice: `event-draft.{service,store}.ts`, `event-drafts.controller.ts`, its dto, `event-draft.entity.ts`, `event-draft-data-rights.contributor.ts`.
    - `identity/{identity.module.ts,crypto/pii-cipher.ts}`, `group/{group.module.ts,group.store.ts}`, `search/cdc/search-cdc.consumer.ts`.
    - `infra/database/{entity-registry.ts,scripts/seed.ts}`, `indexer.module.ts`, `notification/seed/notification-template-defaults.ts`.
    - `test/{requires-sweep.e2e.test.ts,contract/openapi-surface.json,modules/event/event-drafts.test.ts,modules/notification/seed-and-dto.test.ts}`.
  - **Amended — docs:** `docs/JEIGER_PRD.md` §12 (q223–227), `docs/adr/README.md`, `apps/api/src/modules/event/README.md`, `CLAUDE.md` (the `CONTACT_VAULT` / `GROUP_EVENTS` port pattern), `Pending_Tasks.md`.
  - **Dependencies:** none added (this session's bump was `d05ae19`). `pnpm -r outdated` lists only the React Native / Expo group.

  **Known and accepted**

  - `repeating` is not a kind; it waits for P49's recurrence engine. `free` is `is_paid = false` (ADR-051 §1). The name `standard` is undocumented (q223).
  - `events.per_month` is spent on publish, not create (q224).
  - Date and Elite-only events are never indexed (q225).
  - The saved list answers `pending: 'P49'` (q226).
  - A draft still requires a product: `venueBusinessId` preselects a venue on a product draft rather than creating a venue-only draft.
  - `matchId` is stored and refused until P69. Draft lifetime is still q81.
  - `community` events need `permission.community.manage`, checked in the service, because `rbac.ts` permits `gates` only on business-audience keys.
  - The invite throttle counts attempts, because `RedisCounter` has no decrement.
  - Erasure deletes participant rows by `user_id` only, so contact-only invitations naming the same person survive (q227). The ten new limits are working defaults (q227).
  - `POST /events/ai-generate` answers 501 `{pending:'P84'}`, and the interceptor releases the quota.
