# How a premium-organizer tournament feature fits the JEIGER codebase

Scope: read-only survey of C:\dev\jeiger (HEAD 28cf1092, 2026-11-25). "Sources" are repo files; line numbers are as of this commit. Nothing was run (no tests, migrations or git writes).

## 1. What the governing documents say about tournaments, leagues, competitions and organizer plans

### Takeaway

None of the three source-of-truth documents (PRD, PDD, feature map) and no pending task mentions tournaments, brackets, ladders, divisions, rosters or team standings. CLAUDE.md says "Never invent requirements". A tournament feature therefore has to be added to the feature map first, then the PRD (new requirement IDs plus a PRD §12 open question), then the PDD, and only then built. The closest existing concepts are venue **leagues** (billing only, RST-6/RST-7), **RPS leaderboards** (RPS-7) and the organizer plan ladder (PLAN-1).

### Cited Findings

- A case-insensitive grep for `tournament|bracket|competition` in docs/JEIGER_PRD.md finds only: RST-6's "a competition pair is a unit over two neighbouring lanes" (a bowling lane pair) and PRD §12 q1014, where legal checklist A4 asks whether coins earned by winning make a match "a prize competition". The feature map and PDD have no tournament or bracket entry. — [docs/JEIGER_PRD.md:276, 1927](C:\dev\jeiger\docs\JEIGER_PRD.md)
- Of the code hits for "tournament|bracket", only two are in venue code: `apps/api/src/migrations/1789013100000-VenueTeeSheets.ts`, `1789013210000-VenueTeeBlockShotgun.ts` and `modules/business/venue/tee-sheets.controller.ts`. The remaining hits are unrelated uses of the word "bracket" (blind-index, phone, pii, search, errors). There is no tournament module, table or contract. — grep over apps/api/src, packages/contracts/src, apps/web, apps/business, apps/admin
- **PRD §3.2 Non-Goals (v1)** rule out "Cash-prize or wagering mechanics of any kind (RPS is engagement-only; no gambling)" and "Additional game modes beyond RPS". RPS-8 repeats "**no cash prizes or wagering**". Prize pools paid out of entry fees are therefore a non-goal that needs an explicit owner decision and legal review. — [docs/JEIGER_PRD.md:51-56, 221](C:\dev\jeiger\docs\JEIGER_PRD.md)
- **RPS-7** "Game history, stats, badges, leaderboard" (P1). Built as recomputed read models `rps_player_stats`, `rps_leaderboards` and `rps_leaderboard_entries` (one board per period × region, replaced whole) and `rps_cheat_reports`, rebuilt on the `game-standings` queue on `rps.stats_cron`. The ranking rules are a pure, property-tested contracts module (`packages/contracts/src/rps-standings.ts`). Visibility goes through `LEADERBOARD_PROFILES` / `LeaderboardVisibilityRegistry`, and badges through `EARNED_BADGES`. Config: `rps.leaderboard` `{size:100,minGames:1}`, `rps.badge_thresholds`, `rps.cheat_rules`. — [docs/JEIGER_PDD.md §9.5, lines 1385-1391, 2281](C:\dev\jeiger\docs\JEIGER_PDD.md)
- **PLAN-1**: "business plans Free page · Upgrade · Ads · Guest Manager · AI Receptionist · Starter/Standard/Pro organizer · Enterprise — all built in one plan builder". **PLAN-2**: data-driven entitlement matrix, weekly reset, credit expiry. **PLAN-3**: renewals, refunds, failed-payment recovery. — [docs/JEIGER_PRD.md:296-298](C:\dev\jeiger\docs\JEIGER_PRD.md)
- **MON-1**: every fee is a `fee_schedule` row keyed by `stream × region × plan × partner × effective_date`. **MON-2** launch streams include "consumer and organizer subscriptions" and "ticket/dues fees". **MON-3** includes "dynamic pricing". — [docs/JEIGER_PRD.md:327-330](C:\dev\jeiger\docs\JEIGER_PRD.md)
- PRD §12 q35 / ADR-021: organizers get **no default (free) plan**, so "an organizer with no subscription is entitled to nothing beyond the ungated". Feature map §39 and contracts `organizer-pricing.ts` (TASK-092f) add "Starter free-for-first-time, Standard monthly/6-mo/annual, Pro per group". The Pro price is the plan price × the number of approved groups (`quantity_rule_json`, `FREE_GRANTS = ['first_time_organizer']`, PRD §12 q810–q814). — [docs/JEIGER_PRD.md:660-670](C:\dev\jeiger\docs\JEIGER_PRD.md); [packages/contracts/src/organizer-pricing.ts:1-105](C:\dev\jeiger\packages\contracts\src\organizer-pricing.ts)
- Other requirements a tournament would build on:
  - EVT-1: event types (paid, repeating, network…), "each type individually flaggable and entitlement-gated".
  - EVT-8: recurrence.
  - GRP-1..4: groups, roles, RBAC.
  - RSVP-1..4: registration forms, waitlist, QR check-in, paid tickets with refunds and payouts.
  - RSVP-5: dues.
  - PAY-1: Stripe and Stripe Connect payouts.
  - PAY-3: split payments.
  - RST-4..7: venue bookings, courts, lanes, tee sheets.
  - [docs/JEIGER_PRD.md:167-234, 271-277, 293-295](C:\dev\jeiger\docs\JEIGER_PRD.md)

### Inferences

- "Premium organizer tournaments" would be the first organizer-audience product that is not in the documents. The CLAUDE.md order (feature map → PRD → PDD → code) and a new PRD §12 question (the next free number after q1351) are mandatory before any code.
- The no-cash-prize non-goal is the single biggest product and legal constraint. Entry fees with prizes paid out look like a prize competition or wagering under the current docs. The safe default is entry fees as tickets or registrations, with no money prizes, or only non-cash or sponsor-provided prizes, recorded as an open question.

### Gaps

- No document defines the organizer plan tiers' actual entitlements (which keys Starter/Standard/Pro grant). They are data rows set in the admin plan builder, and this survey did not inspect a live database. The seed file `apps/api/src/modules/entitlement/plans/seed/plan-defaults.ts` was not read in full.

## 2. What the recent venue work (golf, bowling, leagues, shotgun starts) models, and where it lives

### Takeaway

All of the TASK-243 work lives in **`apps/api/src/modules/restaurant`**, with config and logic in **`packages/contracts/src/venue-*.ts`** and the owner screens in `apps/business` (`/b/[businessId]/venue`). It models **venue inventory and billing** (lanes, tee sheets, holds, quotes, recurring weekly charges). It does **not** model competition structure: there are no teams, matches, scores, standings or brackets. A "league" here is purely "a weekly event series booked and charged N times".

### Cited Findings

- **Lane rules (TASK-243b, RST-6)** — `business_venue_types.turnaround_minutes`, `max_per_unit` and `adjacency` (none/preferred/required). Lanes are cells in a space; a hold covers `[start, end+turnaround)`. The functions are `venueUnitsNeeded` and `pickVenueUnits`. — [docs/JEIGER_PDD.md §8.5c](C:\dev\jeiger\docs\JEIGER_PDD.md)
- **Courts over cells (RST-5, TASK-241)** — one row per held cell, with `EXCLUDE USING gist (cell_key WITH &&, slot WITH &&)` and no `btree_gist`. The free-unit arithmetic is mirrored in contracts as `freeVenueUnits`. — [.claude/rules/api-events-community.md:337-350](C:\dev\jeiger.claude\rules\api-events-community.md)
- **Tee sheets (TASK-243c, RST-7)** — tables `venue_tee_sheets` (first/last tee, interval, weekdays, players per tee time, pairing, rounds with a price per player), `venue_tee_blocks` and `venue_tee_places`. Tee times are derived by `teeTimesOn`, and `teeBookingFit` decides whether a booking fits. Service: `VenueTeeService`; public route `GET /businesses/:id/tee-times`. Flag: `venue_tee_sheets`.
- **The turn and crossover (TASK-243j/k)** — columns `turn_min` and `crossover`, and `venue_tee_places.start_nine` / `turn_time`. The rules are `teeRouteFit` and `teeHoldingsAt`.
- **Shotgun starts (TASK-243l)** — `venue_booking_quotes.shotgun` jsonb (`holes` 9|18, `starts` {hole, groups 1–3}). Accepting the quote writes a `venue_tee_blocks` row with `reason='shotgun'`, which closes the tee sheet for the round's window (`teeShotgunWindow`). This is the closest thing to "a tournament format" in code, but it is only **inventory blocking for a golf outing**.
- **Quotes for outings and parties (TASK-243e)** — `venue_booking_quotes`: lines, deposit, balance and final-headcount dates, cancellation schedule `{daysBefore, refundPercent}`, `venueQuoteRefundPercent`. Flag: `venue_quotes`.
- **League billing (TASK-243m, q1351)**:
  - Tables `venue_leagues` (one not-cancelled league per `series_id`; `weeks`, `charge_lead_hours`, `retry_hours`) and `venue_league_weeks` (`UNIQUE (league_id, week_no)`, `event_id`, `booking_id`, `charge_at`, `attempts`, `next_attempt_at`, `attempt_transaction_id`).
  - A league is an EVT-8 weekly `COUNT` series. Each week gets an instant hold, and the charge is taken off-session through `VENUE_BOOKING_BILLING.chargeSaved` (idempotency key `venue-league-week:<week>:<attempts>`).
  - Routes: `POST /events/:id/venue-league` and `…/venue-league/cancel`. Config keys: `venue.league_charge_lead_hours` (72) and `venue.league_retry_hours` ([24,48]). Flag: `venue_leagues`.
  - Files: `modules/restaurant/venue-league.service.ts`, `venue-league.store.ts`, `event-venue-league.controller.ts`; `packages/contracts/src/venue-leagues.ts` (`VENUE_LEAGUE_STATUSES` active/cancelled/ended, `VENUE_LEAGUE_WEEK_STATES`); migration `apps/api/src/migrations/1789013230000-VenueLeagues.ts`.
  - [docs/JEIGER_PDD.md §8.5c lines ~877-892](C:\dev\jeiger\docs\JEIGER_PDD.md); [docs/JEIGER_PRD.md q1351 line 2213](C:\dev\jeiger\docs\JEIGER_PRD.md)
- **League gaps the owner already listed as "Not built"** (q1351):
  - no notice when a week is left unpaid (no notification template);
  - no hand payment after the charge instant;
  - no league view on the venue dashboard;
  - no series-wide venue set-up edit.
  - [docs/JEIGER_PRD.md:2213](C:\dev\jeiger\docs\JEIGER_PRD.md)
- **Other shipped venue pieces**:
  - priced extras: `venue_extras`, `venue_booking_extras` (243d);
  - rain checks: `venue_rain_checks` and redemptions, never cash (243f);
  - external booking URL (243g, BIZ-10);
  - sport review criteria: `review_criteria_ratings`, golf and bowling sets (243h, REV-4).
- **Pending follow-ups** in docs/tasks/pending:
  - TASK-243n: bowling waitlist;
  - TASK-243o: session extensions;
  - TASK-243p: dynamic venue pricing (peak/off-peak; asks the owner what "dynamic" means);
  - TASK-243q: scoring, tee-sheet and POS integrations — **blocked** until the owner names a vendor with commercial API access (ADR-181 §5).
  - [docs/tasks/pending/TASK-243n.md…TASK-243q.md](C:\dev\jeiger\docs\tasks\pending)
- Venue types `golf-course` and `bowling-center` are seeded under `sports-recreation/golf-courses` and `/bowling-alleys`. Pickleball, volleyball, basketball, tennis, table tennis, soccer, futsal and billiards venue types come from TASK-240. — [docs/JEIGER_PDD.md §8.5a/8.5c](C:\dev\jeiger\docs\JEIGER_PDD.md); [docs/jeiger-feature-map.md:142](C:\dev\jeiger\docs\jeiger-feature-map.md)

### Inferences

- A tournament engine should **consume** the restaurant module's booking surface rather than extend it. Examples: tournament courts or lanes per round reserved by a venue hold or quote, a golf shotgun quote for a golf tournament, a league series for a season's weekly fixtures. Per CLAUDE.md, it must go through a port and never read the `venue_*` tables.
- TASK-243q (a scoring-system integration) is blocked, so v1 tournament scoring must be entered manually by the organizer or players inside JEIGER.

### Gaps

- Did not inspect `apps/business/src/app/(dashboard)/b/[businessId]/venue` page by page.

## 3. Existing modules, patterns and admin surfaces a tournament module would reuse

### Takeaway

The building blocks are all present:

- the event engine (types, recurrence, registration);
- rsvp/tickets (paid entry, waitlist, QR check-in, refunds, organizer payouts over Stripe Connect Express);
- groups with RBAC;
- the `can()` pipeline with organizer-audience feature keys and an organizer plan holder;
- `fee_schedule` streams;
- the `config` catalogue edited in Super Admin ▸ System ▸ Global Settings;
- flags, notification templates and the analytics source registry.

There is **no PayMongo** anywhere. Payouts are Stripe Connect Express only, to owner types `business` and `user`.

### Cited Findings

**The `can()` pipeline and plans**

- `can()` order: flag → geo → mode → entitlement(plan) → role → quota. It is a guard (`@Requires('key')`) plus the client SDK `GET /me/can`. Keys are namespaced, e.g. `event.create.date`, `venue.book`. — [docs/JEIGER_PDD.md §6, lines 715-735](C:\dev\jeiger\docs\JEIGER_PDD.md)
- **Organizer plan holder (TASK-217, ADR-177)**: on a group route (`@WithGroupContext()` → `groups.primary_organizer_id`) or a network route, organizer-audience keys resolve against the Primary Organizer's plan. Flag `organizer_plan_holder` (default off). "Event-scoped gates stay the caller's (TASK-217b, not filed: it waits on the owner's pricing answers)". — [docs/JEIGER_PDD.md:~735](C:\dev\jeiger\docs\JEIGER_PDD.md)
- **Feature-key catalogue**: `packages/contracts/src/feature-keys.ts`, with `FEATURE_AUDIENCES = ['consumer','business','organizer']` and kinds boolean/limit/quota.
  - Organizer-only keys already exist: `event.create.network`, `attendees.max`, `event.online`, `event.hybrid`, `event.recurring`, `event.ticketing`, `group.dues`, `registration.forms`, `sponsors`.
  - Keys shared with other audiences: `events.per_month` (quota), `groups.max`, `fee.exempt`, `analytics.pro`, `branding`, `api.access`.
  - **No `tournament.*` or `league.*` key exists, and `venue_leagues` is a flag, not an entitlement**: `event-venue-league.controller.ts` deliberately has no `@Requires()` ("booking and paying the venue the event already chose is not…").
  - [packages/contracts/src/feature-keys.ts:27-321](C:\dev\jeiger\packages\contracts\src\feature-keys.ts); [apps/api/src/modules/restaurant/event-venue-league.controller.ts:10](C:\dev\jeiger\apps\api\src\modules\restaurant\event-venue-league.controller.ts)
- **Plan tables**: `plans` (audience, `price_json`, interval weekly…lifetime, `geo_pricing_json`, `trial_days`, `quantity_rule_json`, `first_time_free`), `entitlements(plan_id, feature_key, value_json)`, `user_subscriptions`, `plan_prices` (price book per country/platform), `price_tests`, `billing_subscriptions`, `quotas(user_id, feature_key, used, resets_at)`. — [docs/JEIGER_PDD.md:216-237](C:\dev\jeiger\docs\JEIGER_PDD.md)
- **Entitlement module**: `apps/api/src/modules/entitlement/{can,matrix,plans,quota,pricing,subscriptions,mode,geo}`. Admin edits run through `plans/admin-plans.controller.ts`. Super Admin pages are under `apps/admin/src/app/(admin)/subscriptions/{plans,entitlements,quotas,pricing-geo,trials-coupons,lifetime-plans,consumables,history}`. A new feature key appears in the entitlement matrix as data once catalogued. — repo listing

**Config and flags**

- **Config catalogue**: `packages/contracts/src/config-keys.ts` (~648 keys). It is "the schema of [the config] table … the Super Admin's Central Settings screen renders it". Every key needs a `source`. Product or legal decisions ship with **no default** (`CONFIG_KEYS_WITHOUT_DEFAULT`, which `ConfigStore` refuses to serve until an admin sets a value). Rows can be scoped `global`, `region:XX`, `plan:<id>`, `brand:<id>` (`config-scope.ts`). Admin UI: `apps/admin/src/app/(admin)/system/global-settings`. Precedent for leagues: `venue.league_charge_lead_hours` and `venue.league_retry_hours` at lines 459-477. — [packages/contracts/src/config-keys.ts:1-40, 459-480](C:\dev\jeiger\packages\contracts\src\config-keys.ts)
- **Flags**: `packages/contracts/src/flag-keys.ts` (each entry has key, description and `gates: [featureKeys]`). Venue flags: `venue_types`, `venue_units`, `venue_instant_book`, `venue_facility_payment`, `venue_tee_sheets`, `venue_quotes`, `venue_leagues`, `venue_rain_checks`… CLAUDE.md requires new capabilities to ship behind flags defaulting off. Admin UI: `system/feature-flags`. — [packages/contracts/src/flag-keys.ts:620-770](C:\dev\jeiger\packages\contracts\src\flag-keys.ts)

**Fees and money**

- **`fee_schedule`**: `(id, stream, region, plan_id, partner_id, effective_date, fee_type, value, currency, min, max, active)`, resolved by `resolveFee(stream, region, planId, partnerId, at)` (partner > plan > region > global). `transactions` carries `stream`, `surface`, `region`, `plan_id`, `partner_id` and `fee_schedule_id` for attribution. — [docs/JEIGER_PDD.md:240-245, 1574](C:\dev\jeiger\docs\JEIGER_PDD.md)
- **Fee streams** (closed catalogue `FEE_STREAM_CATALOGUE` in `packages/contracts/src/revenue-streams.ts`): `subscription_organizer`, `ticket_fee`, `dues_fee`, `donation_fee`, `commission_venue_booking`, `commission_costshare`, `commission_rps`, `boost`… There is **no tournament or entry-fee stream**, so a new stream needs the catalogue entry plus a `wave`/`named` mapping to a MON-* line. Admin UI: `monetization/revenue-streams`, `monetization/dynamic-pricing`, `monetization/commissions-rev-share`. — [packages/contracts/src/revenue-streams.ts:98-136](C:\dev\jeiger\packages\contracts\src\revenue-streams.ts)
- **Paid tickets (RSVP-4, P86b, ADR-104)**, the best model for entry fees:
  - Code: `modules/rsvp/tickets`; tables `event_ticket_tiers` (early bird) and `event_ticket_promo_codes`.
  - Fees: `ticket_fee` through `FEE_ENGINE`, waived by `fee.exempt` asked of the buyer.
  - Payment flow: a ledger row is recorded `pending` before a customerless PaymentIntent. A settled order writes the buyer's `rsvps` row, so capacity, the QR code and the door list keep working. An unpaid order holds its places until `hold_expires_at`.
  - Refunds go Stripe-first through commerce's `TICKET_BILLING`. A dispute blocks the payout.
  - The organizer is paid **once per event after it ends** by Connect transfer of the face value (no ticket commission, q646) and only when they hold a payouts-enabled account.
  - Gating: `@Requires('event.ticketing')`. Organizer consoles live in `apps/web` (`/events/:id/{queue,door,tickets,responses,money}`).
  - [docs/JEIGER_PDD.md:1825-1870](C:\dev\jeiger\docs\JEIGER_PDD.md)
- **Pattern rule for money outside commerce**: money leaves through the ports `LEDGER`, `STRIPE_GATEWAY`, `FEE_ENGINE` and `PAYOUT_ACCOUNTS`. The outcome returns as a domain event (e.g. `ticket.payment.updated`), whose listener re-reads the ledger. Settlement is made idempotent by a delayed job, a sweep and the buyer's own read. Capacity sums take `pg_advisory_xact_lock`. — [.claude/rules/api-events-community.md:154-184](C:\dev\jeiger.claude\rules\api-events-community.md)
- **Recurring charges (dues, TASK-103a)**: a narrow seller port (`DUES_BILLING`), one charge per billed period with `UNIQUE (parent_id, period_start)`, retries as offsets, and "unpaid" as a state. Pooled payouts (fundraising, TASK-103b): totals defined as one pure contracts function mirrored in SQL. — [.claude/rules/api-events-community.md:294-327](C:\dev\jeiger.claude\rules\api-events-community.md)
- **Stripe Connect**: Express onboarding in `apps/api/src/modules/commerce/connect/connect.service.ts` ("Stripe Connect Express onboarding — PAY-1"). The `PAYOUT_ACCOUNTS` port answers whether an owner can be paid. `PAYOUT_ACCOUNT_OWNERS = ['business', 'user']`, so organizers are paid as `user` accounts. Connect transfers are already used by settlements (venue payouts minus `commission_venue_booking`), tickets, dues, affiliates and brand rev-share. — [packages/contracts/src/commerce.ts:880-882](C:\dev\jeiger\packages\contracts\src\commerce.ts); [docs/JEIGER_PDD.md:1783-1800](C:\dev\jeiger\docs\JEIGER_PDD.md)
- **PayMongo**: zero matches in the PRD, the PDD, or any .ts/.md under apps, packages or docs. — grep
- **Settlement config keys** (region-scoped): `settlement.payment_window_hours`, `settlement.retry_schedule_hours`, `settlement.max_attempts`, `settlement.deposit_retained_on_cancel`, `event.charge_at`. — [docs/JEIGER_PDD.md:2293-2301](C:\dev\jeiger\docs\JEIGER_PDD.md)

**Events, RSVPs, groups**

- **Events**: an event is one kind (`events.type`, `EVENT_TYPE_RULES`: each kind has its `event.create.<type>` key and a flag) plus `format` and `is_paid`. Secondary capabilities are checked service-side with `EntitlementResolver.can()` (`EventCapabilities`). Other modules read events only through the `EVENT_BOOKINGS` read port. Publish preconditions owned by other modules go through `EventPublishGuardRegistry`. — [.claude/rules/api-events-community.md:15-35, 337-350](C:\dev\jeiger.claude\rules\api-events-community.md)
- **RSVP config precedent**: `rsvp.waitlist_claim_window_minutes`, `rsvp.waitlist_max_entries`, `rsvp.checkin_opens_before_minutes`, `rsvp.form_field_types`; registration form builder P100d. — [docs/JEIGER_PDD.md:2344-2354](C:\dev\jeiger\docs\JEIGER_PDD.md)
- **Groups**: roles Primary/Co/Assistant/Event Organizer/Event Host/Network Admin (GRP-3), Pro Networks (`group/networks`), `GROUP_EVENTS` port. — [docs/JEIGER_PDD.md §4 line ~80](C:\dev\jeiger\docs\JEIGER_PDD.md)

**Supporting modules**

- notification: template pipeline and broadcasts.
- analytics: `AnalyticsSourceRegistry`. Each module answers for its own daily figures; adding a source needs a CHECK migration plus admin and business labels (MEMORY note "New analytics source sweeps").
- trust: `TRUST_DETECTIONS` for automated findings.
- [docs/JEIGER_PDD.md §4](C:\dev\jeiger\docs\JEIGER_PDD.md)

**Admin and organizer surfaces**

- Super Admin top-level sections: advertising, ai, analytics, businesses, cms, content, dating, discovery, enterprise-networks, **events**, **games**, **groups**, home-feed, integrations, locations, **monetization**, money, notifications, profiles, restaurants, **rsvps-attendance**, services-marketplace, social, **subscriptions**, **system**, trust-safety, users. — `apps/admin/src/app/(admin)/`
- Organizer event consoles are in `apps/web`, not `apps/business`, because `apps/business` is scoped to a business or group and cannot reach standalone events (q657). This matters for where a tournament console goes. — [docs/JEIGER_PDD.md:1850-1856](C:\dev\jeiger\docs\JEIGER_PDD.md)

### Inferences

- **Module placement.** PDD §4 has no row for a tournament module. The options are a new module `modules/tournament` (needs a new PDD §4 row and a `.claude/rules` file) or submodules of `event` (as `event/network` and `event/official` are). A tournament's fixtures are naturally events, so a `tournament` module that owns `tournaments`, `tournament_entries` (teams or players), `tournament_rounds`/`matches` and `match_results`, and creates fixtures through an event port, matches the "never read another module's tables" rule.
- **Gating.** New organizer-audience feature keys such as `tournament.create` (boolean), `tournament.max_entrants` (limit) and `tournaments.per_month` (quota) go in `feature-keys.ts`, with a `tournaments` flag gating them in `flag-keys.ts`. The plan tiers grant them as `entitlements` rows. `@Requires()` goes on mutating routes and `organizer_plan_holder` applies on group routes.
- **Entry fees.** Reuse the ticket path (tiers = divisions, the RSVP row = entry) or add a `tournament_entry_fee` stream to `FEE_STREAM_CATALOGUE`. Payouts go to the organizer via `PAYOUT_ACCOUNTS` ('user'). Platform commission is a `fee_schedule` row, never code.
- **Product rules as config keys.** Candidates: `tournament.formats` (enabled list), `tournament.max_rounds`, `tournament.score_dispute_hours`, `tournament.check_in_window_minutes`, `tournament.refund_policy`, `tournament.tiebreakers` (ordered list). Legal or product values ship with no default. Ranking or tiebreak rules should be a pure, property-tested contracts module like `rps-standings.ts`.

### Gaps

- This survey did not verify the full list of plan-builder admin screens or how the entitlements matrix UI renders new keys.

## 4. Conflicts, and what a tournament engine needs that does not exist

### Takeaway

The hard conflicts are the **no cash-prize / no wagering** non-goal, the **"no additional game modes beyond RPS"** non-goal (if tournaments of RPS are meant), and the rule that **no requirement may be invented without doc updates**. Missing pieces are the whole competition layer: formats, seeding, brackets and pools, a match/score model, standings and tiebreaks, dispute handling, team rosters, an entry-fee stream, prize handling, a tournament console in web/business/admin, and notifications.

### Cited Findings

- Non-goals: no cash prizes or wagering; no game modes beyond RPS in v1. — [docs/JEIGER_PRD.md:51-56](C:\dev\jeiger\docs\JEIGER_PRD.md)
- Coins earned by winning are an open legal question (q1014, checklist A4). `virtual_goods.earn_rules` ships with no default. — [docs/JEIGER_PRD.md:1927](C:\dev\jeiger\docs\JEIGER_PRD.md)
- Organizers have no free plan tier (q35/ADR-021), so every tournament capability must be explicitly granted by some organizer plan or it is denied at `plan`. — [docs/JEIGER_PRD.md:660-670](C:\dev\jeiger\docs\JEIGER_PRD.md)
- `PAYOUT_ACCOUNT_OWNERS` is only `business` and `user`, with no group or organization payee. — [packages/contracts/src/commerce.ts:880](C:\dev\jeiger\packages\contracts\src\commerce.ts)
- Event-scoped gates resolve against the caller, not a plan holder (TASK-217b unfiled, awaiting the owner's pricing answers). This affects who pays for a tournament run as a standalone event. — [docs/JEIGER_PDD.md §6](C:\dev\jeiger\docs\JEIGER_PDD.md)
- The scoring or POS vendor integration is blocked (TASK-243q). — [docs/tasks/pending/TASK-243q.md](C:\dev\jeiger\docs\tasks\pending\TASK-243q.md)
- The only "team" concept is business team members (`POST /businesses/:id/team`, q158). There are no sports teams or rosters. — [docs/JEIGER_PRD.md:1034](C:\dev\jeiger\docs\JEIGER_PRD.md)
- The untracked `docs/tasks/pending/TASK-239.md` is unrelated: it covers EVT-3 chip guides on the Create Event form. — [docs/tasks/pending/TASK-239.md](C:\dev\jeiger\docs\tasks\pending\TASK-239.md)

### Inferences — gap list

Each item notes what can be reused.

1. **Docs.** Feature map row(s) (likely §11 Events or a new §), PRD IDs (e.g. a new `TRN-*` family), a PRD §12 question on prizes, formats and pricing, a PDD §4 module row, a PDD schema section and PDD §21 config keys.
2. **Data model.**
   - New tables: `tournaments` (owner/group, format, status machine, sport/venue type, entry rules), `tournament_divisions`, `tournament_entries` (player or team, seed, status, payment link to a ticket order or ledger row), `tournament_team_members` (rosters), `tournament_rounds`, `tournament_matches` (bracket slot, home/away entry, court/lane/tee unit, scheduled event or venue booking ref, state), `tournament_match_results` (an append-only score log with reporter, confirmation and dispute), and `tournament_standings` (a recomputed read model like `rps_leaderboard_entries`).
   - Reuse: recurrence (EVT-8), the venue hold, quote and league ports, and the RPS standings pattern.
3. **Pure engine in contracts.** Bracket generation (single/double elimination, round robin, Swiss, pools → playoff), seeding, bye placement, advancement, tiebreak ordering and the match state machine, all property-tested per CLAUDE.md's quality gates.
4. **Entitlements.** New feature keys and a flag; organizer plan entitlements set in the admin plan builder; quotas such as tournaments per month and entrants max.
5. **Money.**
   - Entry fees through the ticket path or a new `FEE_STREAM_CATALOGUE` stream with `fee_schedule` rows.
   - Team-captain pays vs per-player pay: cost share (CS-*) could split a team fee.
   - Refunds on withdrawal or cancellation as a config-driven schedule (precedent: `venueQuoteRefundPercent` `{daysBefore, refundPercent}`).
   - Organizer payout after the event via Connect.
   - Prizes: none in cash unless the owner and legal reverse the non-goal.
6. **Venue integration.** Reserve N courts or lanes per round (instant hold / RST-5 cells), golf shotgun via a quote, a season via `venue_leagues`. A tournament-level multi-booking does not exist; today each booking is one event's.
7. **Scoring UX.** Player or captain score entry with opponent confirmation, organizer override and dispute window (config). Anti-cheat or abuse filings through `TRUST_DETECTIONS`.
8. **Surfaces.**
   - Public tournament page and bracket view (web/mobile).
   - Organizer console: likely `apps/web` like the event consoles (q657), or `apps/business` for group-scoped tournaments.
   - Super Admin pages (events/games/monetization sections).
   - Venue-side view of tournament bookings.
9. **Notifications.** Templates for draw published, match scheduled or ready, result to confirm, dispute, advancement and final results, plus a domain event on Redis Streams (e.g. `tournament.match.completed`).
10. **Analytics.** A new `AnalyticsSourceRegistry` source (CHECK migration plus labels).
11. **Search.** An index or shelf for public tournaments (OpenSearch) if they are discoverable.

### Gaps

- Not checked: whether `events.type` / `EVENT_TYPE_RULES` can take a new `tournament` kind without migration churn. A new event type is one candidate design; the exact enum location was not read.
- Mobile (`apps/mobile`) implications were not surveyed.
