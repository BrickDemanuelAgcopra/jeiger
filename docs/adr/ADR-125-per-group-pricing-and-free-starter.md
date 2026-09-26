# ADR-125 — Per-group Pro pricing as a Stripe quantity, recounted from the group count; free Starter as a provider-less grant, once per account

- **Status:** Accepted
- **Date:** 2026-09-26
- **Task:** P92 · TASK-092f (split from the original TASK-092d)
- **Refs:** PRD `MON-2` ("consumer and organizer subscriptions"), `PLAN-1` ("Starter/Standard/Pro organizer") ·
  feature map §39 ("Organizer & Pro subscriptions incl. per-group Pro charges": "Starter free-for-first-time,
  Standard monthly/6-mo/annual, Pro per group"; "Subscribe; group count drives price"; "Per-seat/per-group
  pricing model, eligibility for free Starter") · ADR-021 (plans), ADR-033 (subscriptions, `PLAN_PRICING`),
  ADR-122 (lifetime rows), ADR-123 (price books) · PRD §12 q219, q810–q814

## Context

Feature map §39 is the whole specification. No document says what a group is for billing, what "first-time" means,
how long "free" lasts, or how a change in the group count reaches the price. The organizer audience has no default
plan (q219), so today an organizer's first capability is a paid subscription.

## Decision

### 1. A quantity rule on the plan, not a price table

`plans.quantity_rule_json` is `PlanQuantityRuleSchema` — `{ model: 'per_group', minimumQuantity >= 1 }`, `null` for a
flat plan. The plan's price (book, geo pricing, intro offer, coupons — ADR-123, unchanged) is **per unit**, and
`planQuantity(rule, groups)` (contracts) gives the units: the subscriber's groups in `PER_GROUP_BILLABLE_STATUSES`
(**approved**, q811), never fewer than the minimum (q812). Stripe carries it as the subscription item's `quantity`,
so renewal invoices are right without JEIGER computing an amount; `billing_subscriptions.quantity` mirrors it and
MRR multiplies by it. A lifetime plan (one payment) and a store-sold plan (a fixed product) cannot carry a rule; a
non-organizer plan cannot either (`organizer_only`).

The count comes from the group module through **`ORGANIZER_GROUPS`** (`billableGroupCount`, `primaryOrganizerOf`),
a narrow port beside `GROUP_EVENTS` that answers a number and an account id and **throws** on a failed read — a zero
would re-bill a ten-group organizer at the minimum.

### 2. A recount, not an increment, and no lock across the Stripe call

Subscribe sends the quantity; a plan change sends it **always**, because Stripe resets an item's quantity to 1 when
its price changes unless one is given (`ChangeSubscriptionArgs.quantity` is required, so a caller cannot forget it).

`group.updated` names the group and the part that moved. For `group`, `status` and `organizers`,
`OrganizerSeatsListener` asks who runs the group **now** and `OrganizerSeatsService.recount` recomputes each live
Stripe subscription's quantity from the count and sets the **absolute** value (`setSubscriptionQuantity`, prorated by
`billing.proration_behavior` — the plan-change rule). The listener rethrows, so a failure is redelivered.

A lock would serialise two recounts that each write an absolute value, while holding a connection across an HTTP call
with the count read through a second connection (P60). Instead a recount **ends by checking its own work**: after
writing, it re-reads the count and goes round again (at most three passes) if it moved. Whichever recount writes last
therefore compares its write with the live count. A unit test forces the count to move mid-write, and removing the
re-read makes it fail.

The one account no event can name is the organizer a transfer took a group _from_ (the bus carries no people). A daily
job on the `billing` queue (`organizer-seat-sweep`, `billing.organizer_seat_sweep_cron`) recounts every account with a
live Stripe subscription; it also repairs a lost event (q810). The `billing` processor now dispatches on the job name
and fails a name it does not know.

### 3. Free Starter: a row with nothing behind it, granted once

`plans.first_time_free` marks a plan free for an account that has **never held an organizer subscription** in
`billing_subscriptions` — any status; a plan whose audience cannot be read counts as organizer (q813). Such a
subscribe writes a web row with `free_grant = 'first_time_organizer'`: no Stripe subscription, no customer, no period
end, no card and no provider configuration needed. It entitles **until cancelled** (q814); cancelling ends it at once,
and snooze, resume and plan change answer `409 not_renewing`. `billing_subscriptions_free_grant_check` refuses a free
row with a provider, purchase or store behind it, and `billing_subscriptions_free_grant_once` (partial unique on
`(user_id, free_grant)`) makes the grant once per account, so two racing tabs end as one row and one `409`.

## Consequences

- An administrator makes Pro per-group and Starter free in the plan builder; no code names either plan.
- A per-group price follows the organizer's approved groups within one event delivery, except after a transfer
  (within a day).
- MRR (the finance console and the P89 analytics source) counts billed units, and a free row at zero.
- Not decided here: the production minimum, whether suspended or pending groups should be billed, whether a
  transfer should reprice at once, and whether the free grant should lapse (q810–q814). The console is TASK-092e.

## References

`packages/contracts/src/organizer-pricing.ts`; migrations `1789008800000-OrganizerPlanPricing` (entitlement's `plans`) and
`1789008810000-OrganizerSubscriptionQuantity` (commerce's `billing_subscriptions`) — two files because each borrows
a different module's table;
`apps/api/src/modules/group/organizer-groups.{port,provider}.ts`, `GroupStore.countBillable`;
`apps/api/src/modules/commerce/subscriptions/organizer-seats.{service,listener,jobs}.ts`, `subscription.service.ts`,
`dunning.processor.ts`; `StripeGatewayPort.setSubscriptionQuantity`.
