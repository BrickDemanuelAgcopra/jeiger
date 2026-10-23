- [x] TASK-087a · 2026-09-24 · EVT-10 · **Event Boost** — the organizer's half of `EVT-10` and the
      featured override, both of which P79 named this task for by number (PRD §12 q502, q514).

  **P79's Event Boost could not be bought for most events.** `AdSubjectsService.assertOwned` admits
  an event only when the buyer's business is its **venue** — and an event need not have one. Every
  Date Event, every standalone Meetup and every `standard` event has no venue business at all, so
  for those, nobody could buy a boost; and `EVT-10` puts the Boost in the Business/**Organizer**
  column. Three columns closed the door behind that: `advertisers` is keyed on `business_id`,
  `ad_campaigns.business_id` was `NOT NULL`, and `ads.campaigns` is `audience: ['business']`.

  **An advertiser may now be a person, and the two are deliberately not symmetrical.**
  `ad_campaigns` gained `organizer_user_id` beside a nullable `business_id`, and everything postpaid
  — `advertisers`, billing members, invoices, `past_due` — stayed the business's. A person buys one
  prepaid `event_boost` package on-session with their own card, priced for **their own** request
  country and clocked by the **event's** zone, which is what a gift and a ticket already are.
  `PERSONAL_PROMOTION_KINDS` is the Event Boost alone: a featured masonry placement promotes a
  product, and a product belongs to a business. Two CHECKs carry what a service would otherwise have
  to remember, and the first one is not an exclusive-or — `AUTH-6` cannot delete a row the
  append-only transition log references, so erasure **cancels then detaches**, and
  `(business_id IS NOT NULL OR organizer_user_id IS NOT NULL OR status = 'cancelled')` is that
  sentence in SQL. "One winner per business" became one winner per **advertiser** (`advertiserKeyOf`,
  namespaced by owner type, because a business id and an account id must never collide).

  **No feature key, and no audience-mismatched borrow.** §29's matrix sells no tier of "may boost an
  event", so a key would refuse _everybody_ at `can()`'s `plan` step — q543 on its sixth sighting —
  and `ads.campaigns` is a business capability. The gate is the new `event_boost` flag on top of
  `ads`, both seeded off, asked in the service (P82b) and **only at the buy**: listing your boosts
  and cancelling one are never gated, because a switch turned off must stop new purchases rather than
  strand money somebody already spent. `/me/ads/promotions` rather than `/events/:id/boost`, so no
  second controller competes with `EventsController`'s patterns (P82b). Who may buy is the event's
  **organizer alone**, through the port the module already injects — a group editor is a different
  permission and is recorded as q660 rather than guessed at.

  **"Boost reorders ranking" is the term that already exists.** `SRCH-4` names six ranking weights
  and q572 already refused a seventh, and one of the six — `sponsorship` — has always read one
  document field, `featured`. So a running boost writes the same field, asked through a new narrow
  `SPONSORED_SUBJECTS` port that is injected `@Optional()` and **never throws**: not featured is the
  ranking the platform already had, while a thrown read would take an event out of search because an
  advertisement could not be checked. Both ends of the window reindex — `ad_campaign.updated` now
  carries the **promoted subject**, because the indexer cannot ask which event a campaign promotes
  without reading `ad_campaigns` — so the signal is never left on by a timer nobody ran. The lift is
  **zero on a fresh install**: `ranking.weights` has no default, and the shipped ordering is byte for
  byte the one this repository already had.

  **What a live `api-core` showed that no gate could.** Walking the refusal chain with `curl` —
  signed out, signed in, flags off, flags on, no package, a package, somebody else's event, my own —
  each step answered correctly, and the last one wrote the campaign row and then **cancelled it**
  when Stripe was unconfigured, which is "the row first, so a payment can never arrive for nothing"
  actually happening. It also showed an operational fact worth writing down: a **new flag key reaches
  the database only after `db:seed`**, and a process that asked for it beforehand caches the absent
  row as _off_ for the cache TTL — so a capability that still refuses after the switch is flipped is
  a stale record and a restart is the probe that says so.

  **What the contract digest does and does not catch.** `openapi-surface.json` gained the three new
  routes and **nothing else** — and `ServedAdUnit.businessId` became `owner`, which is a
  client-visible change to `GET /ads/serve`. The digest records a body and a response by **schema
  name** (`application/json:AdServeResponseDto`), not by field, so a rename inside a component is
  invisible to it. That is a deliberate trade-off in its design (inlining every schema would make the
  file unreadable) and it is worth knowing before TASK-087e builds the first caller: the digest
  catches a route appearing, losing its bearer requirement or dropping a status, and does **not**
  catch a field changing shape underneath it. The contracts test does — `AdUnitSchema` is `.strict()`
  and parsed by every surface — which is the reason that rule exists.

  **Scope.** TASK-087 carried four features across six API modules and four apps, so it was split
  five ways under CLAUDE.md's overflow rule (the TASK-085 and TASK-086 precedent): **087a** Event
  Boost (this), **087b** event templates, **087c** Instant Match via event QR, **087d** the
  recommend-profile deep link, **087e** the surfaces.

  **Files.** `packages/contracts/src/{ads,flag-keys,config-keys,domain-events}.ts`;
  `apps/api/src/migrations/1789007300000-OrganizerEventBoost.ts`;
  `apps/api/src/modules/ads/{ads.store,ads.views,ads.announcer,ads.errors,ads.dto,ads.module,ads.controller,ads-data-rights.contributor,README}.*`,
  `.../ads/me-ads.controller.ts` (new), `.../ads/entities/ads.entities.ts`,
  `.../ads/campaigns/{ad-subjects,campaign}.service.ts`, `.../ads/promotions/promotion.service.ts`,
  `.../ads/serving/{sponsored-subjects.port,sponsored-subjects.service}.ts` (new),
  `.../ads/serving/{ad-candidate.cache,ad-server.service,click.service,sponsored-units.port}.ts`;
  `apps/api/src/modules/commerce/ad-billing/ad-billing.{port,service}.ts`;
  `apps/api/src/modules/event/search/event-search.contributor.ts`, `.../event/README.md`;
  `apps/api/src/modules/search/{cdc/search-cdc.consumer,index/search-document.types}.ts`;
  `apps/api/src/modules/feed/masonry.service.ts`;
  `docs/adr/ADR-106-event-boost.md`, PDD §5.2/§13/§21, PRD §12 q659–q662, feature map §11/§39,
  `CLAUDE.md`, `Pending_Tasks.md`.

  **Verification.** `pnpm format:check`, `pnpm lint` and `pnpm typecheck` green across all 13
  packages (all four were green at the session's first commit too, so the diff is what they
  measure). `pnpm test`: **8,193 passed, 1 failed** — and the one failure is **not this task's**.
  `test/modules/services/appointments-suggestion.test.ts` expects `{slot:'misaligned'}` and gets
  `{slot:'not_in_window'}`: it takes the _first_ offered slot of a 09:00–17:00 calendar, adds thirty
  minutes and expects the result still to be inside the window, which is only true while that slot
  is not the last of its day. Nothing in `modules/services` or in any contract it reads is in this
  diff, and it was **proved** rather than asserted (the P82b rule): `git stash push --
packages/contracts/src`, rebuild, re-run — it fails identically against `HEAD`'s contracts. It is
  also not a timezone effect: `TZ=UTC`, `Pacific/Auckland` and `America/Los_Angeles` all fail the
  same way, so the variable is the date rather than the local offset. Raised as q663.
  The OpenAPI surface digest was regenerated deliberately and its diff read: exactly the three new
  routes, all bearer-secured, and nothing else moved.
  `pnpm --filter api exec vitest run --project integration test/integration/ads.integration.test.ts`
  — **21 passed**, six of them new and each constructing the state a CHECK refuses rather than
  trusting the service. `… test/integration/search-ranking.integration.test.ts` — **8 passed**
  against the real OpenSearch cluster, two new: a boosted document is lifted **only** once an
  administrator weighs `sponsorship`, and an unboosted one is never penalised (the `filter`-function
  property, which a `field_value_factor` would not have). `test/{requires-sweep,route-shadowing,
public-routes,admin-routes}.e2e.test.ts` — 28 passed over the shipped router. Unit: 42 in
  `test/modules/ads`, 22 in `test/modules/event/event-search.contributor.test.ts`, and the contracts
  suite at 2,282. The migration was applied to the local database (`OrganizerEventBoost
1789007300000`) and the whole flow walked against a live `api-core` on :3001.
