# `ads` module

**PRD areas:** `ADS-1`, `ADS-2`, `MON-3` (touching `SRCH-5`, `BIZ-6`, `HOME-1`, `MON-1`) · **Implemented by:** P79 ·
TASK-079 · **Source of truth:** PDD §4, §13 "Ad auction" · feature map §26, §39 · ADR-087

Campaigns, promotions, placements, the auction, pacing, invalid clicks, attribution, reporting and
billing.

## Status

**Complete for the API.** The business dashboard (TASK-093), the consumer surfaces that call
`GET /ads/serve` and `POST /ads/clicks` (TASK-094) and the Advertising console (TASK-095) are later
prompts. Nothing is sold or served on a fresh install: the `ads` flag is off, `ads.inventory` is closed,
`ads.weights` and `ads.budget_limits` have no default and `ad_packages` is empty. **P87a** added
`EVT-10`'s organizer Event Boost and the featured override (ADR-106); its surfaces are TASK-087e's, and
the `event_boost` flag ships off too. **P101c** added enterprise ads (`enterprise/`, ADR-143): an
organization advertising under a contract an administrator offers and its billing member accepts —
Enhanced Profile, Showcase and Spotlight served and charged as the contract line says, display/video/
CTV/audio catalogued and unsellable, invoices under net terms. The `enterprise_ads` flag ships off. **P101d**
added offline attribution (`attribution/`, ADR-144). **P101g** added audiences, retargeting and the
creative engine (`audiences/`, `creatives/`, ADR-145): an organization's rules about its own customers,
answered for one viewer at a serve by the modules that own each fact; Redis-only retargeting; standard,
co-branded and dynamic variants, each reviewed. The `ads_audiences` and `ads_creative_engine` flags ship
off. **P106e** added syndicated and email advertising (`syndication/`, `email/`, ADR-166): networks behind
`AdNetworkRegistry` (no adapter ships), businesses opting auction campaigns in to network reach, the
network's `ad_syndication_share` fixed per campaign-day; email slots in the newsletter filled per page by
its sender through `EMAIL_ADS`, premium (`ads.free`) suppressed and `ads.email.frequency_cap` capped,
bookings priced once by `ad_email` and reviewed. The `ads_syndication` and `email_ads` flags ship off.
**TASK-106k** invoices both (ADR-169): the nightly invoice carries the auction, every email send group of a
completed UTC day at its booking's frozen price (`ad_invoice_email_lines`, claimed once) and each
syndicated day's difference from what was billed (`ad_invoice_syndication_lines`, a downward restatement
netted and never refunded), each part rounded down on its own; the networks' share is recorded as owed and
settled off-platform.

## The shape

| Piece        | Where                                                          | What                                                                                                                 |
| ------------ | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Advertiser   | `campaigns/advertiser.service.ts`                              | a business and its _billing member_, whose saved card pays (q501)                                                    |
| Campaign     | `campaigns/campaign.service.ts`                                | draft → submit (priced: budget bounds, floor, billable) → review → active ⇄ paused; admin suspend/quality            |
| Promotion    | `promotions/promotion.service.ts`                              | an `ad_packages` SKU bought on-session, reviewed, run from approval, served ahead of bids                            |
| Event Boost  | `promotions/promotion.service.ts`, `me-ads.controller.ts`      | the same package bought by the **organizer** of the event — no advertiser row, priced for the buyer's country (P87a) |
| Featured     | `serving/sponsored-subjects.service.ts` (`SPONSORED_SUBJECTS`) | "is a promotion running on this subject?", asked by the search document that carries `featured` (P87a)               |
| Serving      | `serving/ad-server.service.ts` (`SPONSORED_UNITS`)             | flag → inventory → `ads.free` → promotions → auction → impression                                                    |
| Cached state | `serving/ad-candidate.cache.ts`                                | live, approved, paid-up campaigns with their clamped price and performance                                           |
| Counters     | `serving/ad-counters.service.ts`                               | Redis budgets in milli-minor units, impressions, clicks, frequency, the dirty set                                    |
| Clicks       | `serving/click.service.ts`                                     | impression-id lookup, `classifyClick`, CPC charge clipped to budget, attribution memo                                |
| Stats        | `stats/ad-stats.service.ts`                                    | the minutely flush into `ad_daily_stats`; reports                                                                    |
| Billing      | `billing/ad-invoice.service.ts`                                | the daily invoice run (auction, email sends, syndicated gross — TASK-106k), `past_due`, paying by hand               |
| Enterprise   | `enterprise/`                                                  | contracts, an organization's campaigns, the line terms serving reads, invoicing under net terms (P101c)              |
| Audiences    | `audiences/`                                                   | `AudienceRuleRegistry` (owners register resolvers), saved rules, Redis retargeting (P101g)                           |
| Creatives    | `creatives/`                                                   | variants: organization → partner → review → approved, rotated at the serve; dynamic fills (P101g)                    |
| Listener     | `ads.listener.ts`                                              | `ad.payment.updated`, and leads/conversions from `conversation.updated` / `rsvp.updated`                             |
| Syndication  | `syndication/`                                                 | networks and their adapters, opt-in reach, the sweep (flush) and the ingest (billing run), the share report (P106e)  |
| Email ads    | `email/`                                                       | slots, bookings, `EMAIL_ADS` (the fill: premium, cap, allowance, memory), clicks, the slot report (P106e)            |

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
5. **An advertiser may be a person, and the two are not symmetrical.** `ad_campaigns` names a business
   **or** an organizer (`campaignOwnerOf`, `advertiserKeyOf`), enforced by two CHECKs. Everything postpaid
   — `advertisers`, billing members, invoices, `past_due` — stays a business's; a person buys one prepaid
   `event_boost` package on-session with their own card (`PERSONAL_PROMOTION_KINDS`). "One winner per
   business" is now one winner per **advertiser**. `AUTH-6` cannot delete an organizer's row (the
   transition log is append-only and references it), so erasure **cancels then detaches**, which is the
   one state the owner CHECK permits without an owner.
6. **`featured` is a ranking signal, not a label.** A running promotion puts it on its subject's search
   document through `SPONSORED_SUBJECTS`, and `SRCH-4`'s existing `sponsorship` weight lifts it — no
   seventh ranking term (q572), and no lift at all until `ranking.weights` is set. The port never throws
   and is injected `@Optional()`: not featured is the ranking the platform had before, and an event must
   never fall out of search because an advertisement could not be checked.

## Boundary rules (CLAUDE.md, Backend)

- Other modules reach this one through `SPONSORED_UNITS` only — and, since P106e, the newsletter's
  sender through `EMAIL_ADS` and network adapters through `AdNetworkRegistry`. Nothing reads `advertisers`,
  `ad_campaigns`, `ad_packages`, `ad_daily_stats` or `ad_invoices` from outside.
- This module reads businesses, products, events, media and profiles only through their exported services
  and ports (`BusinessService`, `HoursService`, `ProductService`, `EVENT_BOOKINGS`, `MEDIA_LOOKUP`,
  `MEDIA_CARDS`, `PROFILE_ATTRIBUTES`), and takes money only through commerce's `AD_BILLING`.
- Every mutating business route names `permission.marketing.manage` or `permission.billing.manage` at the
  business, and the selling ones carry `@Requires('ads.campaigns')`; pausing, cancelling and reading do
  not, so a lapsed plan can still stop spending. `POST /ads/clicks` is `@Public()`, waived `beacon`.
- `/me/ads/promotions` carries **no** `@Requires()` and is waived `universal`: §29 sells no tier of "may
  boost an event", and a key no plan grants refuses everybody at `can()`'s `plan` step (q543). The
  capability is the `event_boost` flag on top of `ads`, asked in the service and only at the buy —
  listing and cancelling are never gated. Who may buy is the event's organizer, through `EVENT_BOOKINGS`.
- `/admin/ads` is `@AdminOnly()` with `permission.ad.read` for reads and `permission.ad.manage` for
  decisions, each audited inside its own transaction.
- No product rule is a constant here: `ads.*` config keys and `fee_schedule` rows.
