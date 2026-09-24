# ADR-106 — An advertiser may be a person; and a boost lifts organic ranking through the term that already exists

- **Status:** Accepted
- **Date:** 2026-09-24
- **Task:** P87a · TASK-087a
- **Refs:** PRD `EVT-10` (and `ADS-2`, `SRCH-4`, `AUTH-6`) · PDD §5.2
  (`ad_campaigns`), §11, §13, §21 · feature map §11 ("Event promotion / Boost"),
  §26, §39 · ADR-087 (the ad auction and promotions) · ADR-093 (`SRCH-4`
  ranking) · PRD §12 questions 502, 514, 659–662 ·
  `apps/api/src/modules/ads/promotions/promotion.service.ts`,
  `apps/api/src/modules/ads/serving/sponsored-subjects.port.ts`

## Context

P79 built `ADS-2`'s Event Boost: an `ad_packages` promotion, bought outright,
reviewed, run for the package's days from approval, and served **ahead of any
bid** in search and on event and group pages. It works, and it is a _business's_
— `AdSubjectsService.assertOwned` admits an event only when the buyer's business
is its **venue**, which q514 recorded as a deliberate default and named this
task as the one that would finish the job.

Two halves were left, and both are `EVT-10`'s words:

1. **"Event Boost with budget and targeting"** in the Business/**Organizer**
   column. No organizer could buy one. `advertisers` is keyed on `business_id`,
   `ad_campaigns.business_id` was `NOT NULL`, and `ads.campaigns` is a
   `business`-audience feature key — every door was closed to a person. Worse,
   most events have no venue business _at all_: every Date Event, every
   standalone Meetup, every `standard` event. For those, nobody could buy a
   boost.
2. **"featured override"** in the Super Admin column, which q502 left open as
   "whether a promotion should also lift organic ranking". A boost bought a
   pinned slot and changed nothing about where the event ranked among ordinary
   results.

## Decision

### 1. `ad_campaigns` names a buyer, and the two buyers are not symmetrical

`business_id` becomes nullable; `organizer_user_id` joins it. `AdCampaignOwner`
(`{ type: 'business' | 'organizer', id }`) is what the code passes around, and
`campaignOwnerOf` reads it off the row.

The asymmetry is the decision, not an accident of the schema:

|                      | a business                                   | an organizer                                       |
| -------------------- | -------------------------------------------- | -------------------------------------------------- |
| `advertisers` row    | yes — with a billing member                  | **none**                                           |
| funding              | postpaid auction _and_ prepaid promotions    | prepaid only                                       |
| invoices, `past_due` | yes                                          | **none**                                           |
| what it may buy      | every `AD_PROMOTION_KINDS`                   | `PERSONAL_PROMOTION_KINDS` — the Event Boost alone |
| pays with            | the billing member's saved card, off-session | their own card, on-session                         |
| priced for           | the business's country                       | **the buyer's request country**                    |

A person buys one prepaid package with their own card, which is the same thing a
gift and a ticket already are. Nothing about the postpaid machinery applies, so
none of it was widened. A featured masonry placement promotes a product, and a
product belongs to a business — hence `PERSONAL_PROMOTION_KINDS`, and not
"whatever a promotion is".

Two database CHECKs carry what a service would otherwise have to remember:

```sql
ad_campaigns_owner_check      -- at most one owner, and a row with none is cancelled
ad_campaigns_organizer_check  -- organizer_user_id ⇒ kind = 'event_boost' AND subject_type = 'event'
```

"One winner per business" becomes **one winner per advertiser**
(`advertiserKeyOf`, namespaced by owner type), because an organizer with two
boosted events is the same thing the business rule refuses.

### 2. No feature key. A flag, asked in the service

§29's entitlement matrix sells no tier of "may boost an event", and a feature
key no plan grants refuses **everybody** at `can()`'s `plan` step — q543, now on
its sixth sighting. `ads.campaigns` cannot stand in either: it is
`audience: ['business']`.

So the capability is a flag with an empty `gates` list, asked in
`PromotionService.purchaseAsOrganizer` (the P82b rule): **`event_boost` on top
of `ads`**, both seeded off, either failure resolving off. It sits on top rather
than beside because a boost _is_ advertising, and an operator who turned
advertising off has not asked for half of it to keep selling.

It is asked **only at the buy**. Listing your boosts and cancelling one are
never gated: a switch turned off must stop new purchases, not strand money
somebody already spent.

`/me/ads/promotions` rather than `/events/:eventId/boost` — the buyer is a
person, `/me/*` is where a person's purchases live, and a second controller
registering `events/:eventId/…` is one more pattern competing with
`EventsController`'s (P82b).

### 3. Who may buy is the organizer, and only the organizer

`AdSubjectsService.assertOrganizerOwned` asks `EVENT_BOOKINGS.factsFor`, which
has carried `organizerUserId` since P44 — no new port. A group's
`permission.event.edit` holder may **not** buy a boost for the group's event:
spending somebody's money is not the same permission as editing their event, and
`EventBookingFacts` names no group. Recorded as q660 rather than guessed at.

### 4. The featured override is the term that already exists

`SRCH-4` names **six** ranking terms and q572 already declined to widen them
once. One of the six is `sponsorship`, and it has always read one document
field — `featured` — fed until now by `masonry.featured.buy` alone.

So an Event Boost writes the _same_ field. `EventSearchContributor` asks a new
narrow port, `SPONSORED_SUBJECTS.promotedIds`, and sets `featured: true` while a
live approved promotion is running on the event.

Four properties make it safe:

- **the ads module decides.** `modules/event` may not read `ad_campaigns`, and
  nothing outside the ads module knows what "running" means for a campaign.
- **the port never throws**, and is injected `@Optional()`. An unreadable or
  absent ads module means _not featured_ — never a document that fails to build,
  which would take an event out of search because an advertisement could not be
  checked.
- **both ends of a boost's life reindex the event.** `ad_campaign.updated` now
  carries the promoted subject, and `SearchCdcConsumer` reindexes on it:
  `approved` sets the field, and `completed` (the `ads-flush` job, when the
  window closes), `cancelled` and `suspended` clear it. The signal is never left
  on by a timer nobody ran. An auction campaign is skipped — bidding buys a
  slot, not a ranking.
- **the lift is zero on a fresh install.** `ranking.weights` has no default, so
  the shipped ordering is byte for byte the one this repository already had.

It is a **ranking signal, not a label**. A served unit is marked
`sponsored: true` by the surface that drew it; a boosted event in organic
results is an ordinary result that ranks higher, and is not marked.

### 5. `AUTH-6` cancels before it detaches

An organizer's boost names a **person**, so erasure must detach it — and it
cannot be deleted: `ad_campaign_transitions` and `ad_daily_stats` reference it
`ON DELETE RESTRICT`, and the transition log is append-only by trigger.

So erasure **cancels the boost and then detaches**, in one transaction and in
that order, which is exactly what `ad_campaigns_owner_check` permits: a row with
no owner has been cancelled. Cancelling is the part that matters beyond the
column — nothing should keep advertising on behalf of an account that no longer
exists. The money already taken stays in `transactions`, where commerce's own
retention decides it.

## Consequences

- An organizer can boost any event they organize, whether or not a business
  hosts it — which is most events.
- `ServedAdUnit.businessId` became `owner`. The masonry narrows to
  `owner.type === 'business'` rather than asserting it, because a product
  belongs to a business and a unit whose owner is not one is not a card it can
  draw.
- `AD_BILLING`'s `businessId` is nullable, and the Stripe intent simply omits
  the metadata key rather than sending a blank one: metadata is read by people,
  and an empty id reads as a bug rather than as "none".
- `featured` now means two purchases. Its type comment says so, because a reader
  who assumed one would look for `masonry.featured.buy` and find an event.
- **"Budget" is the package's price.** PDD §13 and q502 decided promotions are
  prepaid packages; a daily budget belongs to the auction, which needs an
  advertiser row and postpaid collection from a consumer card. The _targeting_
  half is literal — `interests` joins the promotion purchase beside
  `countries`/`locationIds`/`platforms`, which is feature map §11's "geo &
  interest targeting". Recorded as q659.
- A boost carries no image. A creative's picture must be one the business or the
  promoted product owns, and an organizer has neither — refused rather than
  silently dropped, so nobody pays for a creative they thought they had chosen.
- `ads.organizer_boosts_max` ships with a working value (3, region-scoped). It
  is an anti-spam bound, not a commercial one: it decides nothing about price,
  ranking or eligibility, which is why it has a default where `ads.weights` and
  `ads.budget_limits` do not.
- Still open: whether a boost should also lift the `/discovery` shelves, whose
  `recommendation.weights` is the same schema object (q661); and q502's own
  remaining half, how many promotions a placement sells at once.
