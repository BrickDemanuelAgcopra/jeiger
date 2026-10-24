- [x] TASK-092f · 2026-09-26 · MON-2, PLAN-1 · **Per-group Pro pricing and free-Starter eligibility — API** (ADR-125,
      PRD §12 q810–q814).
  - **Quantity rule** (`packages/contracts/src/organizer-pricing.ts`): `plans.quantity_rule_json`
    (`{ model: 'per_group', minimumQuantity >= 1 }`, `null` = flat) multiplies the plan's price (book, geo, intro,
    coupons unchanged) by `planQuantity(rule, groups)` — the subscriber's **approved** groups
    (`PER_GROUP_BILLABLE_STATUSES`, q811), never below the minimum (q812). Refused on a lifetime plan, a store-sold
    plan and any non-organizer plan (`organizer_only`).
  - **Group count**: `ORGANIZER_GROUPS` (group module, beside `GROUP_EVENTS`): `billableGroupCount`,
    `primaryOrganizerOf`, both throwing on a failed read; `GroupStore.countBillable`.
  - **Stripe**: subscribe sends the quantity; a plan change **always** sends it (`ChangeSubscriptionArgs.quantity`
    required — Stripe resets it to 1 on a price change otherwise, verified in the installed `stripe` 22.6.2 types);
    new `setSubscriptionQuantity`. `billing_subscriptions.quantity` mirrors it.
  - **Recount** (`OrganizerSeatsService`): recompute, never increment; absolute quantity prorated by
    `billing.proration_behavior`; **no lock across the Stripe call** — each recount re-reads the count after writing
    and goes round again (up to three passes) if it moved. `OrganizerSeatsListener` recounts the group's organizer
    on `group.updated` `group`/`status`/`organizers` and rethrows; a daily `organizer-seat-sweep` job on the
    `billing` queue (`billing.organizer_seat_sweep_cron`, new key) recounts every account with a live Stripe
    subscription — the only way to reach the organizer a transfer took a group _from_ (q810). The `billing`
    processor now dispatches on the job name and fails an unknown one.
  - **Free Starter**: `plans.first_time_free`; an account that has never held an organizer subscription (q813) gets
    a provider-less web row (`free_grant = 'first_time_organizer'`, no Stripe, no card, no period end, no provider
    configuration needed), entitling until cancelled (q814); cancelling ends it at once; snooze, resume and plan
    change answer `409 not_renewing`; `billing_subscriptions_free_grant_once` makes the grant once per account (a
    race is a `409 already_subscribed`).
  - **MRR**: the finance console and the P89 analytics source count billed **units** (a per-group row at its
    quantity, a free row at zero).
  - **Migrations split by owner**: `1789008800000-OrganizerPlanPricing` (entitlement's `plans`) and
    `1789008810000-OrganizerSubscriptionQuantity` (commerce's `billing_subscriptions`), because the first run showed
    `entitlement` and `dating-candidates` map `Plan` without the commerce tables; nine hand-listed suites updated.

  **Files.** `packages/contracts/src/{organizer-pricing(new),plans,commerce,config-keys,index}.ts`,
  `packages/contracts/test/{organizer-pricing(new),lifetime-plans}.test.ts`;
  `apps/api/src/migrations/{1789008800000-OrganizerPlanPricing,1789008810000-OrganizerSubscriptionQuantity}.ts` (new);
  `apps/api/src/modules/group/{organizer-groups.port,organizer-groups.provider}.ts` (new), `group.store.ts`,
  `group.module.ts`; `apps/api/src/modules/entitlement/{entities/plan.entity,plans/plan.service,plans/admin-plans.controller,
plans/plans.controller,plans/dto/plans.dto,subscriptions/plan-pricing.port,subscriptions/plan-pricing.service}.ts`;
  `apps/api/src/modules/commerce/subscriptions/{organizer-seats.service,organizer-seats.listener,organizer-seats.jobs}.ts`
  (new), `subscription.service.ts`, `subscription.store.ts`, `dunning.processor.ts`, `entities/billing.entity.ts`,
  `stripe/{stripe.gateway,stripe.client}.ts`, `finance/finance-read-model.service.ts`,
  `analytics/commerce-analytics.source.ts`, `commerce.module.ts`;
  `apps/api/test/{integration/organizer-pricing.integration.test.ts(new),modules/commerce/organizer-seats.test.ts(new)}`,
  `apps/api/test/modules/{commerce/{support/commerce-fakes,subscription-lifecycle,stripe.client,finance,finance-read-model}.test.ts,
entitlement/{plan.service,admin-plans.controller}.test.ts,analytics/sources.test.ts}`,
  `apps/api/test/integration/{ads,commerce,gifts,settlements,store-billing,tickets,wallet,entitlement,dating-candidates,
lifetime-plans,price-books}.integration.test.ts`, `apps/api/test/quality/check-catalogues.snapshot.json`;
  `docs/adr/{ADR-125-per-group-pricing-and-free-starter.md(new),README.md}`, `docs/JEIGER_PRD.md` (q810–q814),
  `docs/JEIGER_PDD.md` (§5.2, §13, §21), `docs/jeiger-feature-map.md` §39, both task files.

  **Verification.**
  - **Acceptance — per-group price follows the group count**: `organizer-pricing.integration.test.ts` (11, every
    migration applied, the real `groups` table counted by the group module's own `GroupStore`): Pro sold at 2 with
    two approved, one pending and one closed group; approving → 3; closing → 2, restoring → 3; a group created
    straight to approved → 4 (Stripe and the row agree at every step, each move prorated `create_prorations`); a
    transfer leaves the old organizer at 4 until the sweep takes them to 3; closing everything bills the minimum 1.
    Free Starter granted with no provider and projected `renews_at` null; the database refuses a second free row
    (`billing_subscriptions_free_grant_once`), a free row with a Stripe id (`billing_subscriptions_free_grant_check`)
    and a per-group or first-time-free lifetime plan.
  - **Mutation checks**: a count ignoring status (7 integration failures), one recount pass instead of three (the
    convergence test fails), Starter free without the eligibility check (2 unit failures); each restored.
  - Unit: `organizer-seats.test.ts` 27 (quantity on subscribe and on every plan change, recount up/down/min,
    convergence under a moving count, Stripe failure and group-read failure leave the row, retired plan still
    per-group, sweep paging past a failure, the free grant's six rules, the listener's three kinds and four ignored,
    the processor's dispatch); contracts 123 files / 2,622 (organizer-pricing 16 incl. a `fast-check` law); api
    471/472 files, 8,790 passed — the 11 failures are the untracked `claude-md.test.ts`, as at 092c/092d; admin
    33 files / 522.
  - Full `test:integration`: **75/76 files, 1,227 passed, 6 skipped**; the one failure is `services` "refuses a quote
    row whose shape its schema refuses", the recorded container clock-skew case, as at 092c. Its first run found the
    `Plan` entity drift in two hand-listed suites, which is why the migration was split.
  - `pnpm format:check` ✓ · `pnpm turbo run lint typecheck` 23/23 ✓.
  - Found for 092e and written into its line: a plan update is a full replace, so the console's plan form must carry
    `quantityRule` and `firstTimeFree` or saving resets them.
  - No CLAUDE.md edit (mid-restructure in the working tree).
