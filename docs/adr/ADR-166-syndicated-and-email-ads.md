# ADR-166 — Syndicated and email advertising: a network port, opt-in reach, email slots decided per send

- **Status:** Accepted
- **Date:** 2026-10-05
- **Task:** TASK-106e (invoicing of both is TASK-106k, the consoles TASK-106f — TASK-106n since the 2026-10-05 split, built 2026-10-06 as pages of Advertising ▸ Placements —, the dashboard
  TASK-106g — TASK-106q since the 2026-10-05 split, built 2026-10-05)
- **Refs:** PRD `MON-3` ("syndicated and email ads") · feature map §39 rows "Syndicated /
  off-platform advertising" (Businesses "Opt-in to network reach"; Super Admin "Third-party
  network integrations, revenue-share with networks, syndication reporting") and "Email &
  newsletter advertising" (Advertisers "Buy email placements"; Super Admin "Email ad inventory,
  slot manager, frequency caps, suppression for premium members, reporting") · §40 Advertising ·
  PDD §4 (`ads`), §12, §13 · ADR-087 (the ads module), ADR-117 (platform campaigns), ADR-143
  (enterprise ads, q974) · PRD §12 q1124–q1131 (new)

## Context

Feature map §39 names two second-wave advertising streams and what the Super Admin needs for
them, and nothing else: no document names a network, a revenue share, an email that carries
advertising, a cap, or what "premium" means for suppression. Three facts in the codebase shape
the answer:

- **Rendering happens in `notification-worker`**, which composes no ads module (ADR-016). An
  email cannot ask for its advertisement when it is rendered.
- **The newsletter exists**: `marketing.campaign` (ADR-117) is a platform email to people who
  opted in to marketing, paged by `api-worker`.
- **The ad-free perk exists**: the `ads.free` feature key is what a premium plan grants, and the
  serve already answers `adFree` from it.

## Decision

### 1. Networks are rows; integrations are a port, and none ships

`ad_networks` is the Super Admin's list: a key, a name and the **adapter** that talks to the
network, `draft` → `active` → `retired` (final). `AdNetworkRegistry` is a dependency-free provider
of the `@Global()` ads module, exported; an adapter registers itself in its own module's
`onModuleInit`. **No adapter ships** (q1125): a network whose adapter is not registered in the
process cannot be activated (`no_adapter`), and the console says which adapters are installed.

An adapter `upsert`s a campaign idempotently per campaign id, `withdraw`s a reference, and
`report`s one UTC day of delivery. Its report is untrusted input: every row is parsed
(`AdNetworkDeliveryRowSchema`) and a reference nobody asked about is ignored.

### 2. A business opts a campaign in; a sweep carries it

A business opts one of its **auction campaigns that can still run** in to network reach
(`PUT …/campaigns/:id/network-reach`, `@Requires('ads.campaigns')`, the `ads_syndication` switch
under `ads`); `DELETE` withdraws and is never gated. The minutely flush runs the sweep:
`syndicationActionFor` (pure, property-tested) syncs a pair when the switch is on, the campaign is
opted in and **live** (the candidate cache's definition: approved, active, paid up, subject live),
the network active and its adapter registered — and withdraws a synced pair as soon as any of
those stops holding. A failed sync is recorded `failed` and retried after an hour; a failed
withdrawal stays `synced` (money may still be spending) and is retried every sweep.

**A switch turned off withdraws everything.** That is stricter than the P87a posture ("stop new
purchases, never strand money spent"), on purpose: spend at a network is not invoiced to the
advertiser yet (q1127), so nothing may keep spending once an operator says stop. The campaign's
own daily budget is what the network is told it may spend in a day.

### 3. The revenue share is a fee row keyed on the network, fixed per day

What a network keeps of the gross it reports is the `ad_syndication_share` stream's
`fee_schedule` row keyed on the network (`partner_id` = the network's id — the TASK-106a use of
the partner dimension), capped at the gross. It is resolved **once**, when a campaign-day is
first reported, and frozen on `ad_syndication_daily` with the row it came from; a trigger refuses
any change to a day's terms. A network that restates the day moves the figures, never the terms.
No row (or a row in another currency) fixes the day **unpriced**: share 0, counted as unpriced in
the report. JEIGER is the payer (q1126), as with `affiliate_commission`.

The business sees impressions, clicks and spend per network and day; the share is JEIGER's terms
and appears only in the Super Admin's report.

### 4. Email ads are decided by the sender, per page, and remembered

- **A slot** (`email_ad_slots`) is one position (`top`, `bottom`) in one template whose sender
  asks for units — `EMAIL_AD_TEMPLATES`, which is `marketing.campaign` alone (q1129). The Super
  Admin adds, opens, closes and renames slots.
- **The sender asks.** `MarketingCampaignService` asks `EMAIL_ADS` (injected `@Optional()`) before
  each emailing page's trigger and **triggers once per group** of recipients carrying the same
  units, with the group's `ads` variable. The group given none keeps the page's key; every other
  group's key is the page's plus the group's.
- **The fill** (`EmailAdFiller`): the template, `ads` + `email_ads` for the send's country,
  `ads.email.frequency_cap` set there (no default, q1124), an open slot and an approved booking
  running today whose campaign is live — or nobody gets a unit. Then, per recipient,
  **premium** is `can(ads.free)` for the account (a throw is premium — fail toward showing less)
  and **recent** is the frequency window; `allocateEmailAds` (pure, property-tested) suppresses
  premium members, caps everybody at the window's room, never gives a booking more than it has
  left, never carries one advertiser twice in one email, and paces concurrent bookings by the
  share of their sends delivered.
- **Remembered before it is charged.** The decision is written to Redis (a hash per send key,
  keyed by a salted recipient key) **before** sends are taken from the bookings, so a crash in
  between under-counts — JEIGER's loss, never an advertiser's charge for an email nobody got. A
  retried page answers the same groups from that memory, keyed by what was decided rather than
  by what is running now, so its triggers keep their keys and nobody receives a page twice; a
  page that decided "nobody" leaves one marker key instead of a field per recipient.
- **The frequency window** is a Redis sorted set per salted recipient key, one member per unit
  (`<sendKey>|<position>`), trimmed and expiring with the window. Erasure recomputes the key and
  deletes it.
- **Copy.** The `ads` variable is always `{ top, bottom }`, each `{ shown: false }` or a unit
  (`headline`, `body`, `cta`, `url`); the seeded email copy wraps each slot in
  `{{#if ads}}{{#if ads.top.shown}}…`, which renders for the release before this one (strict
  Handlebars allows a missing top-level variable in `#if`, not a missing path), and
  `MarketingEmailAdCopy` refreshes only rows no administrator has saved.

### 5. A booking is priced once, reviewed, and clicked through to JEIGER

A business books one of its live-able auction campaigns into an open slot from today (UTC) for up
to 90 days and between 1 000 and 10 000 000 sends. It needs a billable advertiser (the postpaid
posture: a billing member with a saved card, not past due) and a **`fixed` `ad_email` row** for
the campaign's country in its currency, whose value is the price of 1 000 sends; no row, no
booking (`not_priced`). The price and the row are frozen on the booking with its slot, campaign,
dates and allowance; sends and clicks only grow, and sends never pass the allowance. An
administrator approves or rejects with a reason (q1131: always reviewed); the business cancels.
The campaign's reviewed creative is the unit, so no second creative is moderated.

The unit's link is the promoted page on JEIGER with `?eac=<token>` (q503). The token is the id of
the booking's send group — many recipients, never a person. The page reports it to
`POST /ads/email/clicks` (`@Public()`, waived `beacon`), counted once per viewer and day and
answered 204 whatever happened (q1130). Each slot's day records who was considered, filled,
suppressed as premium, capped and unfilled.

## Consequences

- Nothing is sold or syndicated on a fresh install: both flags ship off, no adapter exists, no
  `ad_email` row exists, and the frequency cap is unset.
- **Neither stream charges anybody yet** (TASK-106k): a booking shows what its sends cost under
  the frozen price, and the report shows gross, share and net, but invoicing the advertiser (and
  paying networks) is the next task.
- A new email that should carry advertising needs its sender to ask `EMAIL_ADS` and its template
  to declare `ads` — a catalogue entry in `EMAIL_AD_TEMPLATES` is a promise the sender keeps.
- The dashboard (TASK-106q) asks the same eligibility rule the services do —
  `campaignCanSyndicate` moved to contracts — so Opt in and the booking form's campaigns cannot
  drift from `campaign_not_eligible`.
- Losing Redis loses the frequency windows (the cap restarts) and the page memories (a retry
  re-decides), never a duplicate trigger already enqueued.

## References

`packages/contracts/src/ads-email.ts`, `ads-syndication.ts` · `apps/api/src/modules/ads/email/`,
`syndication/` · `apps/api/src/migrations/1789011100000-SyndicatedEmailAds.ts`,
`1789011110000-MarketingEmailAdCopy.ts` · `modules/notification/campaigns/campaign.service.ts`
(`adGroupsOf`) · `test/integration/syndicated-email-ads.integration.test.ts`
