# ADR-087 — Advertising: campaigns, promotions, the auction, pacing and billing

**Status** Accepted · 2026-09-19 · P79 · TASK-079
**References** PRD `ADS-1`, `ADS-2` (touching `SRCH-5`, `BIZ-6`, `HOME-1`, `MON-1`, `MON-2`) · PDD §4
(`ads`, `monetization`), §5.2, §13 "Ad auction", §21 · feature map §5, §6, §26, §39, §40 · ADR-030 (the
masonry), ADR-028 (search and its editorial slots), ADR-033 (the ledger and the fee engine), ADR-076 (the
wallet, which owns Spotlight), ADR-085 (settlements: the pay-link and refund-on-arrival rules) · PRD §12
q500–q519

## Context

PDD §13 gives the auction one sentence — "`rank = bid × quality × relevance` computed at query time from
cached campaign state; invalid-click filtering by device/IP heuristics; pacing via Redis budgets" — and
feature map §26/§39 list what surrounds it: self-serve campaigns with budgets, targeting, an objective and a
creative; placements across the home masonry, search, event and group pages, the product feed and mobile;
CPC and CPM; impression and click limits; "hide ads for premium members"; CPC floors and ceilings and a
package catalogue; Event Boost, Spotlight and Featured masonry placement as promotion products with
approval; and click, lead, spend and conversion reports. No document states a number for any of it.

The repository had named the pieces and built none of them: `ads.campaigns` and `ads.free` feature keys,
an `ad_cpc` fee stream, `ad_spend` and `boost` transaction types, an `ads` business plan, an internal
`permission.ad.manage` and Advertising role, an `ads.weights` key with no default, and a search card whose
`sponsored` flag P21 said the auction would one day set. Nothing could bill a business: every Stripe
customer and saved card belongs to a person.

## Decisions

### 1. An advertiser is a business; its bill is a person's card

`advertisers` has one row per business naming a **billing member** — the member who holds
`permission.billing.manage` there and called `PUT /businesses/:id/ads/advertiser` — whose default saved card
pays. That is the billing identity business plans already use (a business plan is its member's
subscription); a second, business-keyed billing identity would duplicate Stripe customers, payment methods,
frozen-payment checks and erasure for one feature (q501). Commerce exposes it through **`AD_BILLING`**, a
port the ads module injects; it never reads `billing_profiles` or `transactions`.

### 2. The auction, made computable

`rank = eCPM × quality × relevance`, all in `@jeiger/contracts` (`rankAdCandidates`) and property-tested:

- **bid → eCPM.** CPM is the bid; CPC is `bid × pCTR × 1000` with `pCTR` smoothed toward a prior. A CPC
  and a CPM bid are not comparable otherwise.
- **quality** ∈ (0, 1] per creative, 1 until an administrator (or a future optimiser) sets it — feature map
  §26's "ranking override". CTR is deliberately _not_ in it; it is already in a CPC bid's value.
- **relevance** is specificity: `(1 + Σ w·matched) / (1 + Σ w·answerable)` over keyword, category, geo and
  interest. With every weight at zero it is 1 and the auction is on bid alone.
- **Targeting is a hard filter** (`targetingMatches`): a dimension a campaign targets must be answered and
  matched, and one the request cannot answer does not match — the flag evaluator's rule. So a keyword
  campaign serves on search only, a city campaign only where a place is known.
- The weights and the prior are `ads.weights`, which **has no default**: an auction nobody has weighted
  serves nothing, and promotions still serve (q500).
- **Price is first-price, clamped** (`clearingPrice`): the bid, capped at the ceiling; a bid under the floor
  does not enter. Floor and ceiling are the `min`/`max` of the winning `fee_schedule` row on `ad_cpc` or the
  new `ad_cpm` stream, resolved for the campaign's region (q508).
- Ties break on a per-request seed, then the id; at most one winner per business and per subject.

The **cached campaign state** is `AdCandidateCache`, in memory per process for `ads.cache_seconds`: live
approved campaigns, an advertiser in good standing, a subject its owner says is live, the clamped price and
thirty days of impressions and clicks. What changes per request — targeting, frequency, pacing — is not
cached.

### 3. Pacing, counting and privacy live in Redis; reports and invoices in PostgreSQL

Budgets are Redis counters keyed by the campaign's own day (`campaignDayOf`, in the business's IANA zone) in
**milli-minor units**, so a CPM impression's thousandth of a penny is an integer. A CPM impression's cost is
taken with `INCRBY` and given back with `DECRBY` if it passed the cap; a CPC click's charge is taken the same
way and clipped to what is left (`takeUpTo`) — pipelined commands, not Lua, the house rule. `even` pacing
holds spend to the share of the day that has passed. The per-placement counters flush minutely into
`ad_daily_stats` through a dirty set (the P20 arrangement); a lost Redis under-bills, never over-bills.

An impression is counted **when it is served** (q519) and carries a random 128-bit **impression id**, stored
in Redis for the click window with what a click needs. `POST /ads/clicks` takes nothing else. Invalid clicks
— duplicate, from a viewer other than the one served, by a member of the advertising business, too fast,
over the viewer or network velocity limits (`ads.invalid_click_rules`, working defaults that err toward not
billing) — are counted and never charged, and the answer is the same either way (q509). The anonymous viewer
key and the network key are SHA-256 over a **random salt minted per UTC day and kept only in Redis** for two
days, so no address is recoverable afterwards by anybody.

Attribution memoises a signed-in viewer's valid click for `ads.attribution_window_hours`: a user↔business
thread opened afterwards is a **lead**, an RSVP of `going` to a promoted event a **conversion**, each counted
once per person, campaign and day (q511).

### 4. Auction campaigns are postpaid and invoiced daily; promotions are prepaid

A campaign is checked **when it asks to spend** (`submit`): the budget within `ads.budget_limits` (no
default — "a low daily minimum" names no number; q506), the bid over the floor, and a billable advertiser
(a billing member who still manages billing, with a saved card, and no unpaid invoice).

The daily `ads-billing` job invoices each advertiser's **completed** days (ended in the campaign's zone) under
the advertiser's lock, marking the statistics rows it covers in the same transaction, and charges the
billing member's card off-session after commit. Spend under one minor unit carries over until it is worth a
charge; an invoice rounds down. The ledger row is `ad_spend` on stream `ad_cpc` with `fee_amount = amount`
(all of it JEIGER's; q512). A decline, no card or no billing member makes the invoice `failed` and the
advertiser **`past_due`**: the candidate cache drops its auction campaigns and the billing member is told.
There is no automatic re-charge (q516); `POST …/invoices/:id/pay` pays on-session and `ad.payment.updated`
settles it. The most an advertiser can owe unbilled is about a day's budget per campaign.

A **promotion** is paid first, on-session (`boost`, stream `boost`), its price fixed on the row at sale.

### 5. Promotions buy a slot, not a bid

`ADS-2`'s SKUs are `ad_packages` with country-else-global prices, shipping **empty**. Two kinds:
**Event Boost** (an event at the business's venue — `ads.campaigns` is a business capability; an
organizer's boost and organic event ranking are `EVT-10`/P87, q514) and **Featured masonry placement** (a
product, served as a sponsored masonry card — distinct from `HOME-1`'s plan-granted `featured`, which is an
ordering). **Spotlight is P68's consumable** and is not re-implemented (q502). A paid promotion is reviewed,
runs for its package's days **from approval**, and fills its placement's slots **ahead of** any bid —
feature map §26's "ranking override" — rotated when there are more than slots. Rejected or cancelled before
going live, it is refunded in full; cancelled while running, it is not (q515). A declined card leaves it
waiting for another on the same intent, and money that arrives after its buyer cancelled is refunded (the
ADR-085 rules; the webhook no longer marks an advertising row `failed` on a browser-side decline).

### 6. One decision service, injected optionally by the pages that show ads

`SPONSORED_UNITS` (the `AdServer`) answers "which units go on this page, for this viewer?" for every
surface: search and the masonry in process, and `GET /ads/serve` for the event page, group page, product
feed and the phone. In order: the `ads` flag (seeded off), the region's `ads.inventory` (shipped **closed**,
q504), the viewer's `ads.free` (answered `adFree: true`), promotions, then the auction; every unit is
`sponsored: true`. "Mobile" is the `platforms` targeting dimension from `x-jeiger-platform`, not a sixth
placement (q505).

The plan proposed registries in search and the feed that the ads module would fill. `FeedModule` is neither
`@Global()` nor in `api-worker`, so that would have meant importing it into the ads module; instead the ads
module is `@Global()` and the two owners inject the port `@Optional()` — a root without it (the indexer)
simply shows no advertising. Search pins units after its editorial slots on the first page; the masonry
interleaves them into each page **after** the slice (never first; `interleaveSponsored`), because an
advertisement depends on the viewer and a budget and can never be part of the cached ordering.

### 7. Review and the optimiser

Creatives are reviewed before they serve (`ads.review_mode` = `manual`, q510); approval, rejection (with a
note), suspension, reinstatement and quality are audited admin decisions on `permission.ad.manage`, reads on
the new non-mutating `permission.ad.read` (the P55 split). A creative's image must be media the business or
the promoted product owns, and is drawn only while `MEDIA_CARDS` still returns it approved. One creative per
campaign (q513). The "AI optimization" hook is `AD_OPTIMIZER` with a `none` adapter that suggests nothing
(q517).

## Consequences

- Nothing is sold or served until an operator acts: the `ads` flag, `ads.inventory`, `ads.weights`,
  `ads.budget_limits` and (for promotions) `ad_packages`. `GET /admin/ads/rules` says which are unset.
- Serving costs about fifteen Redis round trips per unit served; the candidate cache keeps PostgreSQL off the
  hot path. A pause or suspension reaches serving within `ads.cache_seconds`.
- Other modules gained no dependency on the ads module beyond one optional port; the ads module reads
  businesses, products, events, media and profiles only through their exported services and ports.
- Left for later prompts: the dashboard and consumer UI (TASK-093/094), the admin console (TASK-095),
  organizer Event Boost and organic boost ranking (P87), enterprise ads (P101), revenue attribution (P92).
