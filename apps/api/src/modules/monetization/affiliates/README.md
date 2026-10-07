# `monetization/affiliates` — the partner registry and affiliate attribution

**PRD areas:** `MON-4`, `MON-1` · **Implemented by:** P106c · TASK-106c, TASK-106i (payouts) ·
**Source of truth:** feature map §39 "Partnerships & affiliates", PDD §13, ADR-164, ADR-167

A partner gets tracking-code links to products and venues. A signed-in buyer who followed one and
then buys a gift inside the link's cookie window earns the partner an `affiliate_commission`. JEIGER
pays it out over Connect (TASK-106i).

## Shape

| Piece                         | What it owns                                                                                                |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `AffiliatePartnersService`    | `partners`, `partner_contracts`: the registry, a business's application, contracts and their one active row |
| `AffiliateLinksService`       | `affiliate_links`: making a link (target checks, `own_target`), its tracking code, disabling it             |
| `AffiliateClicksService`      | `affiliate_clicks`: following a link (window fixed at the click, velocity), claiming a click once signed in |
| `AffiliateConversionsService` | `affiliate_conversions`, `affiliate_commission_entries`: attributing a gift, reversing it, the reads        |
| `AffiliateGiftsListener`      | `gift.updated` → `reconcileGift`; registered by `AffiliatesJobsModule` in `api-worker` alone                |
| `AffiliatePayoutsService`     | `affiliate_payouts`, `affiliate_payout_lines`: deciding and paying payouts, the reads, the console retry    |
| `AffiliatesProcessor`         | the `affiliates` queue's hourly `affiliate-payouts` job (`AffiliatesJobsModule`, `api-worker` alone)        |
| `OrderingPartnersProvider`    | `ORDERING_PARTNERS`: the live integration partner an ordering provider is, for `restaurant/ordering`        |
| `AffiliatesStore`             | every SQL statement but the payouts'; `AffiliatePayoutsStore` holds those                                   |

## Rules worth knowing before changing anything

- **The attribution rule is in contracts.** `affiliateVerdictOf` takes the buyer's claimed clicks and
  answers `none`, `attributed` or `refused`: the last valid click covering the purchase inside its
  window (`clicked_at ≤ paid_at < expires_at`), claimed no later than the purchase, decides; it is refused for an inactive partner, a
  self-referral, or a purchase faster than `affiliates.min_seconds_to_convert`. It is property-tested,
  and a refused last click is never handed to an earlier one.
- **The window is fixed at the click.** `expires_at` comes from the contract in force when the click
  is taken. Nothing later moves it.
- **Apply state, not events.** `reconcileGift` reads `GIFT_FACTS` and does what the gift's state
  says: paid and standing → attribute once (`UNIQUE (source, source_id)`), undone → reverse once
  (`UNIQUE (conversion_id, kind)`). The event it was woken by does not matter.
- **The rate is a `fee_schedule` row**, resolved with the partner as `partner_id` and fixed on the
  conversion (`affiliate_conversions_guard`). It is capped at the price. No row means unpriced for
  good.
- **Fraud checks answer like good clicks.** Velocity and self-referral clicks are recorded and never
  earn. Every link that cannot be followed is `unknown_code`. A claim answers 204 whatever happened.
  No address is stored: the velocity key is salted per day and the salt lives only in Redis.
- **The flag `affiliates` is asked only when something begins** (applying, making a link, a click,
  an attribution). Disabling, reading and reversing are never gated.
- **Cross-module facts come from ports:** `GIFT_FACTS` (a purchase), `BusinessService` and
  `ProductService` (a link's target), `RbacService.grantsOf` (who the partner's people are),
  `FEE_ENGINE`.

- **A payout claims entries, never a period** (TASK-106i). `affiliatePayoutOf` (contracts) counts an
  accrual once it is `affiliates.payout_hold_days` old and every reversal at once — a reversal after
  a payout is carried against the next — and pays only when the net reaches the currency's
  `affiliates.payout_minimums`. Neither key has a default: nothing is paid until both are written.
  A payout is decided under the partner's advisory lock, and paid with the ledger row and the Stripe
  transfer both keyed `affiliate-payout:<id>`, so every retry sends the same money once. Only an
  `active` partner is decided for or paid.

## Boundary rules

- Nothing outside this folder reads these tables. `restaurant/ordering` asks `ORDERING_PARTNERS` (the
  one export that makes `AffiliatesModule` `@Global()`) which integration partner a provider is.
- Admin routes carry `@AdminOnly()`. They read on `permission.plan.read` and write on
  `permission.finance.manage`, each write audited in its own transaction.
- Dashboard routes ask `permission.billing.manage` (apply, earnings) or
  `permission.marketing.manage` (links, standing) at the business (PRD §12 q1114). `apps/business`
  draws them as two sections, **Affiliate program** and **Affiliate links** (TASK-106p, q1142).
- Every link is answered with its shared `url` — `notification.web_base_url` + `/a/<code>`
  (`affiliateLinkUrl`, TASK-106p). That path is a contract with the web route that records the click
  and keeps its id in an `HttpOnly` cookie until sign-in (q1139, q1141); change it in contracts or
  not at all. The refusals (`AFFILIATE_REJECTIONS`) live in contracts so the dashboard words them.
