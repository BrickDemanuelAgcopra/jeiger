# ADR-123 — The dynamic pricing engine: a price book resolved behind `PLAN_PRICING`, tests by the flags' hash, intro offers as discounts

- **Status:** Accepted
- **Date:** 2026-09-26
- **Task:** P92 · TASK-092c
- **Refs:** PRD `MON-3` ("dynamic pricing") · feature map §39 ("Dynamic pricing engine": "price varies by location,
  plan length, tier, package size, platform, promotion, cohort" — "price books per country/currency/platform,
  price tests (A/B), promo & intro offers, store-price parity rules, price-change scheduling"), §29 ("geo
  pricing … intro offers") · ADR-021 (plans), ADR-033 (`PLAN_PRICING`, coupons), ADR-086 (store parity), ADR-122
  (the duration catalogue) · PRD §12 q797–q806

## Context

A plan's price was three columns read in a fixed order (`intro_offer_json` > `geo_pricing_json` > `price_json`),
country only. There was no platform price, no way to schedule a change, no price test, and two defects in how an
offer reached Stripe:

1. `SubscriptionService.subscribe` created the Stripe price from the **intro** amount, so a subscriber on an intro
   offer paid the intro price for ever;
2. a repeating coupon's `durationInPeriods` was sent to Stripe as `duration_in_months` whatever the plan, so a
   three-period coupon on an annual plan discounted one invoice.

`GET /plans` published every plan's global price whatever the visitor's country, so the page and the checkout could
already disagree.

## Decision

### 1. A price book, resolved by one pure rule

`plan_prices` (entitlement, beside `plans`) holds rows naming optionally a **country**, a **platform** (`web`,
`apple`, `google`) and a **price-test variant**, each in force from `effective_from` until `effective_until`.
`resolvePriceBook` (contracts) picks, among the rows in force whose dimensions all match the buyer, the most
specific — variant 4, country 2, platform 1 — then the one that took effect last, then a book row before a legacy
one, then the id. The plan's own three fields are the book's **oldest rows** (`legacyPriceRows`, in force since the
epoch), so a plan with no book rows prices exactly as before and any equally specific book row replaces its legacy
twin by being newer. `PLAN_PRICING.quote(planId, { country, platform, userId, at })` is the one read; `priceFor`
is `quote` for a visitor on the web.

### 2. Scheduling is writing the next row; a price is never edited

`plan_prices_frozen` refuses every UPDATE but moving `effective_until` and the DELETE of a row already in force.
The console schedules (never in the past, 60 s slack), ends (not in the past) and withdraws (only before it
starts), each audited. "Now" for those writes is PostgreSQL's, because the trigger reads `now()` too — the suite
found a price stamped with the API's clock deletable while the database's ran behind (q805). A scheduled change
prices **new** sales; an existing subscription keeps the Stripe price it was sold on (q798).

### 3. Price tests over the flags' hash

`price_tests` (variants with shares in basis points, a `control` required, shares summing to 10 000;
draft → running → ended; **one running test per plan**, a unique partial index). A buyer's variant is
`assignPriceVariant(rolloutBucket(userId, 'price_test:<key>'), variants)` — the `FLAG-1` bucket, moved to
`common/rollout-bucket.ts` so flags and pricing share one hash — so the price shown is the price charged on every
page and pod. A visitor is control. A variant's price is a book row naming it; a variant with no row is priced as
the book. The sale records the book row and the test/variant on `billing_subscriptions` (copied, no foreign key
across modules), and `GET /admin/finance/price-tests/:id/results` counts sales per variant from commerce's own rows
— sales, not conversion (q800).

### 4. Intro offers and coupons are discounts in months

The checkout creates the Stripe price at the **list** amount and applies an intro offer as a repeating Stripe
discount (`introDiscountOf`: list − intro, for periods × months-per-period), under a deterministic coupon id so
every subscriber on the same offer shares it; a plan change never carries an intro. A repeating coupon is mirrored
**per length in months** (`jeiger_coupon_<id>_<m>m`). A weekly period is not a whole number of months, so an intro
offer on a weekly plan is refused by the builder and the book (q801) and a repeating coupon on one is refused
`wrong_interval` (q802). Stripe coupons are now found by id before being created — an idempotency key lives a day.
An intro offer and a coupon stack (q799).

### 5. Store-price parity

A store charge is compared with the book's price **for that store** (a store uplift is a row, not a mismatch),
within `billing.store_price_parity_tolerance_bps` (global, default 0 — exact, q803); `GET /admin/pricing/parity`
compares the book's web and store prices per country against the same tolerance.

### 6. The public price list quotes the viewer

`GET /plans` answers each plan's price and intro as the book would charge this viewer (edge country, web, their
variant when signed in); a plan not sold to them is left out, and the free default is listed as before (q804).

### 7. Considered, not folded: consumables and ad packages

`consumable_sku_prices` and `ad_package_prices` already resolve country-else-global and have no platform, test or
schedule asked of them; moving them into `plan_prices` would give a plan's table two kinds of subject. They stay,
and the resolver is reusable when one of them needs a dimension (q797).

## Consequences

- The acceptance is `price-books.integration.test.ts`: legacy pricing unchanged; country, platform and scheduled
  rows taking over where and when; the freeze trigger and the audit; stable hash cohorts near their shares, a
  visitor as control, one running test per plan; the checkout at list price with a six-month intro discount and
  the sale's row and variant recorded and counted; the parity report under two tolerances. Mutation-checked: a
  resolver that ignores the variant fails three tests.
- Subscriptions sold with an intro offer **before** this change are on a Stripe price at the intro amount and keep
  paying it; correcting them is a finance decision (q806).
- The console is TASK-092e.

## References

`packages/contracts/src/{price-books,plans,commerce,store-billing,config-keys}.ts`;
`apps/api/src/migrations/1789008700000-PriceBooks.ts`;
`apps/api/src/modules/entitlement/{entities/price-book.entity,pricing/*,subscriptions/plan-pricing.*,plans/plans.controller}.ts`;
`apps/api/src/modules/commerce/{subscriptions/*,coupons/coupon.service,stripe/*,store/store-billing.service,finance/admin-price-tests.controller}.ts`;
`apps/api/src/common/rollout-bucket.ts`.
