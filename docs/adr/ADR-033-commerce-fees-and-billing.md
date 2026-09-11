# ADR-033 — The fee engine, the ledger, the subscription lifecycle and Stripe

**Status:** Accepted · **Date:** 2026-09-10 · **Prompt:** P26 · TASK-026
**Requirements:** `PAY-1` (web), `PLAN-3`, `MON-1` · **Design:** PDD §4 `commerce`/`monetization`, §5.2 `fee_schedule`/`transactions`, §13 · Feature map §28, §29, §39

## Context

`modules/commerce` and `modules/monetization` were the last two empty PDD §4
scaffolds that any P0 requirement depends on. Three P0 requirements sat on
them — `PAY-1` (Stripe web billing, saved methods, Connect payouts), `PLAN-3`
(the subscription lifecycle) and `MON-1` (every fee is a `fee_schedule` row) —
and P14 had already written the sentence this prompt answers into
`user-subscription.entity.ts`: "the lifecycle … is `PLAN-3` and belongs to P26,
which owns Stripe and the store webhooks. What P14 needs is to *read* them
correctly and to invalidate a cache when they change."

PDD §5.2 gives two of the twelve tables and gives them in full. PDD §13 gives
`resolveFee`, the settlement timing and "every money movement is a
`transactions` row". Feature map §28 and §29 give sixteen finance-console
columns and a five-verb lifecycle, and name **no** number for any of them.
Everything below that is not transcribed from those is a working default, and
each says so.

**The prerequisite this prompt was supposed to have does not exist.**
`docs/IMPLEMENTATION_PLAN.md` §5 lists "Stripe test keys (P26)" as something
supplied before this prompt runs; `apps/api/.env` still holds
`sk_test_replace_me`. §11 records what was done about it.

## Decision

### 1. Two modules, because `fee_schedule` has eight readers and `transactions` has seven

The fee engine is `modules/monetization` and everything else is
`modules/commerce`. PDD §4 files them separately and the split earns itself:
eight later prompts resolve a fee (gifts, settlements, mobile billing, ads,
tickets, boosts, the public API, virtual goods) and seven of those also record a
ledger row. Both questions are **ports** — `FEE_ENGINE` and `LEDGER` — so not
one of those modules imports either of these.

`STRIPE_GATEWAY` is the third export, for P77's transfers and P78's receipts.
No store and no service is exported from either module.

### 2. A percentage is integer basis points, and rounding is stated rather than inherited

CLAUDE.md's money rule is "integer minor units; no float money". A percentage
stored as `2.9` is a float that reaches the multiplication, so `fee_schedule.value`
is an integer for every type: **basis points** for `pct`, minor units for
`fixed`, unused for `tiered`.

Rounding is half-up **on the magnitude**, written out rather than delegated to
`Math.round` — whose `-0.5` is `-0`, so a negative amount would round toward
zero while a positive one rounds away. Amounts are non-negative everywhere in
JEIGER, so this is defence rather than a live bug; a money function whose
behaviour depends on a sign it never sees is one nobody can reason about later.

`min` and `max` clamp **after** the calculation and `min` wins: a schedule with
`min > max` is a contradiction an administrator can write, and applying `max`
then `min` means the floor survives — the direction that never charges *less*
than the platform stated.

A `tiered` ladder is **marginal**: each band prices only the slice of the amount
inside it, and each band's percentage rounds on its own slice. The alternative —
the whole amount priced at the band it lands in — has a discontinuity at every
boundary where one more cent of basket costs several dollars of fee, and that is
a thing merchants find.

### 3. The specificity ladder is a config row, not a constant

PDD §13 says "partner > plan > region > global". That sequence is the **default
of `commerce.fee_schedule_ref.resolution_order`**, a config key P07 already
shipped for exactly this, rather than a constant in the resolver. An operator
disables a whole rung without deleting anybody's rows.

Two consequences follow and both are deliberate:

- **A row competes on the most specific column it carries**, not on a score. A
  row naming both a partner and a region is the *partner's* row. A score would
  need a tie-break between "partner + region" and "plan + region" that no
  document answers and no administrator could hold in their head.
- **A dimension the context cannot answer does not match** — the rule
  `GeoEligibilityRegistry` and `FlagsService` both state. A row aimed at Germany
  does not price a charge for a caller nobody could place.

### 4. The fee engine fails **open**; the ledger does not

An unreachable `fee_schedule` charges **no fee**, logged at `error`. That is the
opposite of `RESTRICTIONS` and the asymmetry is the argument: a restriction
leaking through is the platform failing to enforce a safety decision, while a
fee that fails to resolve costs a commission on one transaction. Failing closed
there would mean a database blip stops people paying each other — an outage of
the product to protect a rounding error.

`LEDGER` throws. A charge that happened and was not recorded is money the
platform cannot account for, and the finance console would show a smaller GMV
than the processor with nothing to explain the gap.

A stream with **no row** is also no fee, and not an error: `fee_schedule` ships
empty (see §10), and a platform with no monetization configured must still be
able to take a payment.

### 5. The ledger's money is immutable in the database, and the erasure pointers are not

CLAUDE.md forbids mutating ledger rows. `transactions_money_immutable()` refuses
any UPDATE that changes `type`, `amount`, `fee_amount`, `tax_amount`,
`currency`, `stream`, `surface`, `provider`, `parent_transaction_id` or
`created_at`. `status`, `refunded_amount`, `provider_ref` and `metadata` stay
writable, because a payment genuinely has a lifecycle.

`payer_id` and `payee_id` are **deliberately outside** that list. An `AUTH-6`
erasure may not delete a financial record — it is kept under a legal obligation
— so detaching it is the only thing it can do, and a trigger that froze the
pointers would make the ledger the one place an erasure could not reach.

A refund is a **new row** with `parent_transaction_id`, never an edit.
`transactions_refund_within_parent()` re-totals the parent's live reversals on
every insert with the parent locked `FOR UPDATE`: two concurrent partial refunds
would otherwise each read the same stale total and each pass. A `failed` or
`cancelled` reversal is excluded from the total, because it moved no money and
counting it would exhaust the parent's balance and make the retry impossible.

`comparison IS DISTINCT FROM` throughout the trigger, not `<>`: a nullable column
moving from NULL to a value is a change, and `<>` answers NULL for that
comparison — which would let exactly the edits the trigger exists to stop
through.

### 6. `commerce` never writes `user_subscriptions`

That table belongs to `modules/entitlement`. The P26 prompt's "webhooks …
updating `user_subscriptions`" is satisfied through **`SUBSCRIPTION_WRITER`**, a
port that module provides, and the read half is **`PLAN_PRICING`**, which
answers a plan's price with geo pricing and any intro offer already resolved.
`commerce` decides *what the state is*; `entitlement` decides *what it means for
a capability*.

`billing_subscriptions` is commerce's own row beside the projection rather than
six columns added to `user_subscriptions`. Stripe identifiers, a cancellation
reason, a dunning counter, a snooze window and a coupon binding have no
entitlement meaning, and growing that table columns it never reads would put two
modules' concerns in one row.

**The order is fixed**: `billing_subscriptions` first, then the projection. A
failure between them leaves the account entitled for at most
`entitlement.cache_ttl_seconds` and the next webhook re-projects; the other
order would leave the entitlement claiming something commerce has no record of,
and nothing would correct it. A projection failure is logged and never rethrown
— by that point somebody's card has been charged.

**A projection that changes nothing publishes nothing.** Stripe sends
`customer.subscription.updated` for metadata edits, and an event per delivery
would drop every subscriber's entitlement cache on a provider housekeeping
sweep.

### 7. One subscription vocabulary, and `paused` means `grace`

`plans.ts` already fixes `SUBSCRIPTION_STATUSES` and states which of them
entitle. `billing_subscriptions.status` uses the **same** enum, and
`subscriptionStatusFromStripe` is the single translation. Two vocabularies would
mean an account whose commerce row says one thing and whose entitlement row says
another.

Two mappings carry a decision:

- **`past_due` → `grace` or `past_due`, and the plan decides.**
  `plans.grace_days` is "how long a failed renewal keeps entitling", so the
  function takes the window rather than being a lookup table. That is the whole
  of feature map §29's "grace period".
- **`paused` → `grace`.** Feature map §29: "snooze keeps subscription". A
  snoozed account has not lapsed and has not cancelled, and `grace` is the one
  status that means "still entitled, not currently billing".

An **unknown** status from a future API version maps to `expired`. Stripe adds
statuses; a default of `active` would grant paid capabilities on the strength of
a word this code has never seen.

### 8. Recovery is two config keys, and the grace window opens once

`billing.dunning_schedule_hours` (`[24, 72, 168]`) is a list of offsets from the
failure and `billing.dunning_max_attempts` (`3`) bounds how many are made. Two
keys rather than one because the useful schedules are not evenly spaced — the
second attempt wants to be soon, for a card momentarily over its limit; the last
wants to be late, for a card that was replaced — and because a deployment that
leaves recovery to Stripe's own Smart Retries sets the count to **zero** and
changes nothing else. A schedule shorter than the count repeats its last offset,
so the two cannot combine into an attempt with no time to happen at.

**Grace and dunning are different clocks.** `plans.grace_days` decides how long
the account stays *entitled*; the schedule decides how often JEIGER *tries
again*. The window opens on the **first** failure and is not restarted by later
attempts — otherwise three retries would entitle somebody for three times the
grace the plan promises.

**A failed attempt is its own ledger row**, and `failed` is terminal in the
state machine. A retry is a new PaymentIntent and therefore a new row; reusing
one would overwrite the evidence of attempts one and two.

**JEIGER does not cancel when recovery is exhausted.** Stripe's own dunning
settings own that, and cancelling here would race them. The subscription lapses
when the grace window closes.

### 9. A replayed webhook is a no-op, and the database says so

`webhook_events (provider, event_id)` is unique and the handler **claims the
delivery before it dispatches**, with `INSERT … ON CONFLICT DO NOTHING`. Not a
read-then-insert: Stripe's retry schedule starts at seconds, so a pod that was
slow to answer genuinely does get a second delivery while the first is still
running, and two deliveries that each passed a read would each dispatch —
`invoice.paid` dispatched twice is a subscription extended twice.

`DO NOTHING` rather than catching the unique violation, for the reason P25
recorded in ADR-032 §1: in PostgreSQL a constraint violation aborts the
enclosing transaction.

**A verified delivery always answers 200**, even when the handler failed. A
non-2xx tells Stripe to retry for three days, and an event this code cannot
handle does not become handleable by arriving a thousand more times — what it
needs is an operator, and a `failed` row in the webhook log is how they find it.
The genuinely transient case, the database being unreachable, fails *before* the
recording, so the request throws and Stripe does retry. The split falls out of
the ordering rather than needing a rule.

**Signature verification is not behind `STRIPE_GATEWAY`.** It is a security
control rather than an API call, and a fake that "verified" a signature would
make the integration test prove nothing about the thing most worth proving.
`StripeWebhookController` calls `Stripe.webhooks.constructEvent` directly, in
every environment including the test one, which is why `bootstrap.ts` now passes
`rawBody: true`.

### 10. Nothing commercial is seeded, and two keys have no default at all

`fee_schedule` and `coupons` ship **empty**, for the reason `entitlements` does
(PRD §12 question 33): a commission percentage and a discount are commercial
decisions, and the one place nobody re-reads a guess is the table that looks
like it is working.

`billing.connect_countries` and `billing.connect_currencies` go further: they
are in `CONFIG_KEYS_WITHOUT_DEFAULT`, so `ConfigStore` **refuses to serve them**
and Connect onboarding answers 503 until an administrator writes them. Which
markets JEIGER may open a payout account in is a licensing question per
jurisdiction and a currency it settles in is one it holds a balance in; an empty
array would read as "everywhere" to the resolver. The service distinguishes "no
list has been set" from "your country is not on it", because those are very
different things to be told.

Every other `billing.*` key has a working default and names its source. Two are
downstream of something real rather than invented: `billing.refund_window_days`
is 14, the EU distance-selling cooling-off period, and
`billing.statement_descriptor` is bounded at 22 characters because the card
networks are.

### 11. The integration suite runs against a fake gateway, and the live variant skips itself

This repository has no Stripe test keys. So `STRIPE_GATEWAY` is a port and
`FakeStripeGateway` implements it — modelling Stripe's *behaviour* (idempotency
keys returning the same object, the period on the item, a card that declines)
rather than re-implementing its types — and the whole chain runs against it:
a real `billing_subscriptions` row, a real projection, a real
`subscription.changed` publish, real constraints, and a **real signature
verification** signed with `Stripe.webhooks.generateTestHeaderString`.

`commerce-stripe-live.integration.test.ts` runs six assertions against the real
test API and `describe.skipIf`s itself while the key is the placeholder. The day
somebody pastes one in, it starts running with no code change. Recorded as a PRD
§12 open question.

### 12. JEIGER archives Stripe's invoice; it does not render one

An invoice is a legal document whose layout, numbering, tax wording and
retention are decided by the jurisdiction it is issued in. Stripe produces one,
numbers it and keeps it compliant per market, and it is the document the
cardholder's statement reconciles against. A *second* document with JEIGER's own
layout would be two records of one transaction that can disagree — the one
property an invoice must not have.

So a worker fetches the hosted PDF into the **private** bucket and the console
serves a signed URL. What that buys over linking to Stripe is what an archive is
for: the document survives the Stripe account, and
`billing.invoice_pdf_retention_days` (2 555 — seven years, the common statutory
floor) is JEIGER's to honour. `0` disables archiving entirely.

### 13. GMV and net are different numbers and both are always reported

Feature map §39: "GMV vs net revenue split". `gross` is the sum of `amount` —
everything that moved through JEIGER; `net` is the sum of `fee_amount` — what
JEIGER kept. The read model returns both on every row and never a single
"revenue" figure, because reporting one as the other is the most common way a
marketplace overstates itself.

**Reversals are counted separately, not netted off.** Netting would make a
month's GMV change retroactively every time somebody refunded, and "how much did
we transact in March" has one answer that does not move.

**MRR normalises to a month and excludes lifetime plans.** A weekly plan counts
52/12 (not 4×, which understates it by 8%) and an annual plan a twelfth; a
`lifetime` plan counts **zero**, because it is not recurring revenue and
`PLAN-1`'s lifetime tier would otherwise inflate the figure permanently. It
appears in `gross` on the day it is sold, like any other one-off.

### 14. Fraud alerts are a read model, not a thirteenth table

Feature map §28's "fraud alerts" is answered by querying `webhook_events` for
the `radar.*` and `review.*` families. The payload is already stored and already
signature-verified; a table whose every row is a copy of one of these would be a
second thing to keep in step. If Radar alerts ever need to be *worked* —
assigned, resolved — they become cases in `modules/trust` rather than rows here.

## Consequences

- **On a fresh database every stream charges no fee and Connect onboarding
  answers 503.** Both are the reversible direction, and both are asserted.
- **Stripe sends no receipts**, because the Stripe customer carries the account
  id and nothing else — `modules/commerce` may not read `users`. JEIGER sends
  them through `NotificationsService`, which honours the suppression list and
  the account's preference. Recorded as a PRD §12 open question.
- **A ledger row survives an erasure**, detached rather than deleted. So does an
  invoice. Both are financial records kept under a legal obligation, and this is
  the first data-rights contributor in the platform that *retains*.
- **`bootstrap.ts` now buffers every request body twice**, bounded by the
  existing 256 kB limit. That is the price of the one security control in the
  payment path being real.
- **`api-worker` gains two queues**, `billing` and `invoice`. The first's normal
  state is "full of jobs that are not due yet", which an operator must not
  confuse with a worker that is down.

## Alternatives considered

- **One module instead of two.** Rejected: `fee_schedule` is read by eight
  modules that have nothing to do with billing, and a `commerce` import in
  `modules/ads` would be the module rule broken for no gain.
- **`commerce` writing `user_subscriptions` directly.** Rejected: two modules
  writing one table makes "why did this account lose Premium" a question with
  two possible answers in two codebases.
- **Netting refunds off GMV.** Rejected — §13.
- **Storing a percentage as a decimal.** Rejected — §2.
- **Rendering JEIGER's own invoice.** Rejected — §12.
- **Catching the unique violation on a webhook replay.** Rejected — §9, and
  ADR-032 §1 already learned it the hard way.
- **Failing closed on an unresolvable fee.** Rejected — §4.
