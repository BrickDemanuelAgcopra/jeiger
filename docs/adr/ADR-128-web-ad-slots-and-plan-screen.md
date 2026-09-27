# ADR-128 — Web ad slots and the consumer plan screen: a server-drawn slot that never breaks a page, clicks as beacons, and one plan screen every upgrade prompt leads to

- **Status:** Accepted
- **Date:** 2026-09-26
- **Task:** P94 · TASK-094a (split from TASK-094)
- **Refs:** PRD `ADS-1`, `ADS-2`, `SRCH-5`, `PLAN-1`, `PLAN-3`, `PAY-1`, `MON-5` · feature map §26 ("Placements …
  hide ads for premium members"), §29 (consumer plans), §39 ("Pay-to-remove-ads conversion") · ADR-087
  (advertising), ADR-126 (value drivers) · PRD §12 q505, q819, q832, q837–q841

## Context

P79 built the ad server and left the event page, the group page and the product feed to the consumer surfaces
(`GET /ads/serve`), with search and the masonry labelled inline. P92i made both checkouts accept `adPromptId` and
recorded (q832) that the web had neither a slot to draw the "Remove ads" prompt on nor a plan screen to carry it
into. The upgrade notices (P72) linked nowhere for a `plan` denial for the same reason. Surveying the web for this
task also found that no surface had ever reported a sponsored click, and that the masonry never drew its label
(q840).

## Decision

### 1. The slot is a Server Component that cannot fail its page

`AdSlot` asks `GET /ads/serve` for its placement with the page's own subject excluded and its category and place as
targeting facts, forwards the edge headers (targeting is by country and place, P75) and the session when there is one
(`adFree` and the prompt are answers about the viewer). **Every failure is an empty slot** — an outage, a switched-off
flag, a shape the app does not recognise (logged naming the route). Three outcomes are drawn: units, each labelled
"Sponsored" in text that also leads the link's accessible name; one muted "ad-free" line when the plan hides
advertising (q841); nothing.

### 2. A click is a beacon to a same-origin BFF

The link is already navigating, so the report is `navigator.sendBeacon` (a `keepalive` fetch as fallback) to
`POST /api/ads/clicks`, which checks same-origin, accepts only the contracts' `{ impressionId }`, forwards the edge
headers (the API judges validity by client address, q509) and the session, and answers a bare status nobody reads —
the analytics beacon's arrangement (ADR-115). The same helper serves the slot, the masonry and search.

### 3. Every destination is a web route

`adDestinationOf` names `/businesses/:id` and `/products/:id`, which were not routes; both now redirect to the
listing (q839), so a unit's `destination` is used as-is and the web and the phone keep one path per subject.

### 4. One plan screen, reached by one helper

`plansPath({ planId?, promptId? })` in contracts is where the upgrade notices, the "Remove ads" link and Settings
send people. The page parses `GET /plans` with the new `PublicPlanSchema` (held to the API's output by a test) and
decides each card's control with `planControlOf` over the plan's own fields and the viewer's live subscription — never
a slug. "Live" is `liveSubscriptionOf` (trialing, active, grace, past_due), now shared with the business billing
screen, whose copy had omitted `grace`. A store subscription is changed at the store; a lifetime one never.

### 5. The checkout keeps card data in Stripe and the key with the decision

Subscribing uses the default card; the API's `no_payment_method` refusal is what opens the card step (a SetupIntent,
Elements `confirmSetup`, then `payment-methods/sync` and the subscribe with a **new** key). A lifetime plan is a
PaymentIntent confirmed in place. `adPromptId` rides every form when the page carried one; the API attributes or
ignores it. Success redirects with a closed-list outcome; cancellation takes a reason and never `immediate`.

## Consequences

- A fresh database serves nothing and sells nothing: `ads` ships off, `ads.inventory` closed, and every paid consumer
  plan `draft` — the spec plants a live promotion and a priced plan and restores both.
- The plan screen cannot compare what plans include until `GET /plans` publishes cells (q838).
- The phone's slot, prompt and plan screen are TASK-094h/094i over the same helpers.

## References

`apps/web/src/components/ads/`, `apps/web/src/app/api/ads/clicks/route.ts`, `apps/web/src/lib/client/ad-click.ts`,
`apps/web/src/app/(consumer)/plans/`, `apps/web/src/actions/plan.actions.ts`, `apps/web/src/lib/plan-view.ts`,
`packages/contracts/src/plans.ts`, `apps/web/e2e/ads-and-plans.spec.ts`.
