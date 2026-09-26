# ADR-126 — Value drivers: an ad-free upgrade credited to the serve that prompted it, a support queue routed by `support.priority`, early access as an entitlement, and boost terms on the pack

- **Status:** Accepted
- **Date:** 2026-09-26
- **Task:** P92 · TASK-092g (split from the original TASK-092d)
- **Refs:** PRD `MON-2`, `PLAN-2` · feature map §39 ("Pay-to-remove-ads conversion": "Upgrade prompt on ad slots",
  "Ad-free entitlement rules, conversion analytics (ad impression → upgrade)"; "Premium value drivers": "Entitlement
  mapping, support-tier routing (priority queue SLA), early-access flags"; "Visibility boosts & profile promotion":
  "Boost SKUs, duration/multiplier, regional pricing (extends §15/§26)"), §38 (support console) · ADR-076 (Spotlight),
  ADR-087 (ads serving), ADR-121 (attribution), ADR-122 (lifetime sales) · PRD §12 q818–q825

## Context

Three §39 rows had their Super Admin column half-built. P79 refuses to serve advertising to an `ads.free` holder,
but nothing connected an advertisement to the upgrade it may have sold. `support.priority` has been a catalogued
perk since P14 with no consumer — there was no support request to route. "Early access" was named and not
catalogued. A Spotlight had one duration and one multiplier per region, so a "boost SKU" could only differ by
quantity.

## Decision

### 1. The prompt is a bearer id bound to an account, claimed at checkout, frozen on the first charge

A serve that drew at least one unit for a **signed-in** viewer, with the `ads_free_upsell` flag on, mints a
**prompt id** (`AdUpgradePromptService`): 128 random bits, base64url, naming a Redis record of the account,
placement and instant for `ads.upgrade_prompt_hours` (24, the window P79 credits a click's lead in — q818). It
rides `/ads/serve` as `upgradePrompt`; the surfaces that only label sponsored cards (feed, search) do not carry it
(q819).

`POST /me/subscriptions` and `POST /me/lifetime-purchases` accept `adPromptId`. `SubscriptionAttributionService`
claims it through the ads module's `AD_UPGRADE_PROMPTS` port and keeps it only when the record is **this
account's** and the plan bought **grants `ads.free`** (`PLAN_IN_FORCE.grantsFeature`, one plan's own cell) — an
upgrade to a plan that still shows advertising is not an ad-free conversion. Anything else is ignored, **never
refused**: attribution must not cost anybody their upgrade (the P92a posture).

A web subscription's first charge arrives by webhook, so the checkout's knowledge is kept in
**`subscription_attributions`** (commerce, one row per subscription, written once): the surface — which
`POST /me/subscriptions` had always accepted and dropped — and the prompt. The invoice handler puts both on the
ledger row of the **first** invoice (`billing_reason: subscription_create`); renewals stay `system` with nothing.
A lifetime sale writes the prompt straight onto its sale row. Its own table rather than columns on
`billing_subscriptions`, which nine integration suites map from a hand-listed subset of migrations.

`GET /admin/finance/ad-free-conversions` counts succeeded subscription charges carrying a prompt per placement and
divides by that placement's served impressions (`ad_daily_stats` through the same port). The rate is `null` where
nothing was served and a measured `0` where something was and nothing converted (P85e). A trial converts when it
first charges; refunds are not subtracted (q825).

### 2. A request's tier is decided when it is filed, and the queue is one pure order

`support_requests` (trust, beside the support console): a member files a subject and a body
(`POST /me/support-requests`, waived `universal` — every account may ask; the `support_requests` flag is asked in
the service, P82b). `can(support.priority)`, nothing consumed, decides the **tier, frozen on the row** — a lapsed
plan does not demote a waiting request and an upgrade after filing does not jump a queue. `due_at` is the tier's
`support.response_sla_hours` for the filer's region, from the filing instant; both tiers ship **unset** because a
promise to a customer is not a number to invent (q820), so the queue is ordered and promises nothing until an
operator writes hours. A `can()` that throws files the request standard rather than refusing it.

The queue (`GET /admin/support/requests`, `permission.user.read`) is every request not closed, sorted by
`compareSupportQueue` — priority tier, then the earliest deadline (none last), then the oldest, then the id: a
total order in contracts, property-tested. An agent moves a request along `SUPPORT_REQUEST_TRANSITIONS` under its
row lock, audited in the same transaction, on the new `permission.support.manage` (Customer Support). An account
holds at most `support.open_requests_max` open requests (5, an anti-spam bound that ships with a value — q821),
counted under a per-account advisory lock. The rows are the filer's words, so they have a `DataRightsRegistry`
contributor. There is no reply channel: an agent answers out of band (q824).

### 3. Early access is a feature key and a flag dimension, answered lazily

`early_access` (boolean, every audience) is a matrix cell, so the plan builder decides which tiers include it
(no tier does by default — q822). A flag targeted `earlyAccess: true` is on for a caller whose plan grants it.
The flags module is `can()`'s step 1 and cannot import the entitlement module, so the answer comes through
`EarlyAccessRegistry`, filled by `EarlyAccessContributor` in the entitlement module's `onModuleInit`. It is asked
**only** for a flag whose targeting names the dimension, only for a signed-in caller, once per `evaluateAll`; an
absent or throwing resolver is "no" (a dimension the context cannot answer does not match). `early_access` gates
on no flag, so the nested `can()` never asks the flags module again.

### 4. Boost terms live on the Spotlight pack and are read through the lot

`consumable_skus.boost_json` (`ConsumableBoostSchema`: minutes 1–10 080, multiplier > 1 and ≤ 100) is allowed on a
Spotlight pack only, written at creation and **frozen by a trigger** — terms are part of what was sold. The wallet
receipt carries the terms of the lot it spent (joined through `wallet_lots.sku_id`, no copy to drift); Spotlight
runs a pack credit on its own terms and a grant or plain pack on the region's, deciding `unconfigured` **after**
the spend (handing the credit back) because the region's rows are no longer always needed. The window records the
multiplier (`dating_spotlights.multiplier`, `NULL` = the region's) and `rankCandidates` scores each spotlit
candidate at its own. Regional pricing was already the SKU's. Ad promotion packages (Event Boost, featured masonry)
already carry a duration and regional prices and take their slot ahead of the auction, so a multiplier would mean
nothing there (q823).

## Consequences

- An operator can answer "how many upgrades did the masonry's ads sell?" per placement, and every such sale's
  ledger row names the prompt that sold it.
- `support.priority` finally does something; with no SLA hours configured it orders, and says it promises nothing.
- A plan can include early access, and a flag can be aimed at the tiers that do, without naming a plan.
- A pack can sell "3 hours at 1.5×" beside the region's default Spotlight, and a later edit cannot move it.
- The consoles for all four (and 092h's finance analytics) are TASK-092i.
