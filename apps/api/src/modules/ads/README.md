# `ads` module

**PRD areas:** `ADS-1`, `ADS-2` (touching `SRCH-5`, `BIZ-6`, `HOME-1`, `MON-1`) · **Implemented by:** P79 ·
TASK-079 · **Source of truth:** PDD §4, §13 "Ad auction" · feature map §26, §39 · ADR-087

Campaigns, promotions, placements, the auction, pacing, invalid clicks, attribution, reporting and
billing.

## Status

**Complete for the API.** The business dashboard (TASK-093), the consumer surfaces that call
`GET /ads/serve` and `POST /ads/clicks` (TASK-094) and the Advertising console (TASK-095) are later
prompts. Nothing is sold or served on a fresh install: the `ads` flag is off, `ads.inventory` is closed,
`ads.weights` and `ads.budget_limits` have no default and `ad_packages` is empty.

## The shape

| Piece        | Where                                              | What                                                                                                      |
| ------------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Advertiser   | `campaigns/advertiser.service.ts`                  | a business and its _billing member_, whose saved card pays (q501)                                         |
| Campaign     | `campaigns/campaign.service.ts`                    | draft → submit (priced: budget bounds, floor, billable) → review → active ⇄ paused; admin suspend/quality |
| Promotion    | `promotions/promotion.service.ts`                  | an `ad_packages` SKU bought on-session, reviewed, run from approval, served ahead of bids                 |
| Serving      | `serving/ad-server.service.ts` (`SPONSORED_UNITS`) | flag → inventory → `ads.free` → promotions → auction → impression                                         |
| Cached state | `serving/ad-candidate.cache.ts`                    | live, approved, paid-up campaigns with their clamped price and performance                                |
| Counters     | `serving/ad-counters.service.ts`                   | Redis budgets in milli-minor units, impressions, clicks, frequency, the dirty set                         |
| Clicks       | `serving/click.service.ts`                         | impression-id lookup, `classifyClick`, CPC charge clipped to budget, attribution memo                     |
| Stats        | `stats/ad-stats.service.ts`                        | the minutely flush into `ad_daily_stats`; reports                                                         |
| Billing      | `billing/ad-invoice.service.ts`                    | the daily invoice run, `past_due`, paying by hand                                                         |
| Listener     | `ads.listener.ts`                                  | `ad.payment.updated`, and leads/conversions from `conversation.updated` / `rsvp.updated`                  |

Every rule the service applies is a pure function in `@jeiger/contracts` (`ads.ts`): targeting,
relevance, eCPM, the rank and its tie-break, the floor/ceiling clamp, pacing, the campaign day, click
classification, slot positions and the campaign lifecycle table.

## Four things to know before changing anything

1. **Nothing outside this module decides what an ad costs or whether it shows.** Search and the masonry
   ask `SPONSORED_UNITS` and label what they get; they never filter, rank or price. The port is injected
   `@Optional()` so a composition root without this module serves no advertising.
2. **Redis is the pacing truth, PostgreSQL the billing truth.** Budgets are taken with `INCRBY` and given
   back with `DECRBY` when they pass the cap; the flush copies counters with `GREATEST` and never moves
   spend on a row an invoice has billed. Losing Redis loses unbilled spend — JEIGER's loss, never an
   advertiser's.
3. **A served unit is an impression, and its id is the click's only credential.** 128 random bits, kept in
   Redis for the click window. Invalid clicks are counted and never charged; the click route answers the
   same destination either way.
4. **Postpaid auction, prepaid promotions.** A campaign cannot be submitted without a billable advertiser;
   the daily run charges completed days after commit; a decline makes the advertiser `past_due`, which the
   candidate cache reads.

## Boundary rules (CLAUDE.md, Backend)

- Other modules reach this one through `SPONSORED_UNITS` only. Nothing reads `advertisers`,
  `ad_campaigns`, `ad_packages`, `ad_daily_stats` or `ad_invoices` from outside.
- This module reads businesses, products, events, media and profiles only through their exported services
  and ports (`BusinessService`, `HoursService`, `ProductService`, `EVENT_BOOKINGS`, `MEDIA_LOOKUP`,
  `MEDIA_CARDS`, `PROFILE_ATTRIBUTES`), and takes money only through commerce's `AD_BILLING`.
- Every mutating business route names `permission.marketing.manage` or `permission.billing.manage` at the
  business, and the selling ones carry `@Requires('ads.campaigns')`; pausing, cancelling and reading do
  not, so a lapsed plan can still stop spending. `POST /ads/clicks` is `@Public()`, waived `beacon`.
- `/admin/ads` is `@AdminOnly()` with `permission.ad.read` for reads and `permission.ad.manage` for
  decisions, each audited inside its own transaction.
- No product rule is a constant here: `ads.*` config keys and `fee_schedule` rows.
