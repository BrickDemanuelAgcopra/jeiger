# ADR-144 — Offline attribution: the Conversion API, Store Visits and call tracking

- **Status:** Accepted
- **Date:** 2026-10-01
- **Task:** P101d · TASK-101d
- **Refs:** PRD `ADS-3` · feature map §26 row 4 ("Conversion API, Store Visits, call tracking"; Super
  Admin "offline attribution, tracking numbers") · PDD §4 (`ads`), §5.2 · ADR-087 (attribution memos,
  viewer keys), ADR-133 (`TelephonyRegistry`), ADR-120 (the signature recipe), ADR-143 (enterprise
  ads) · PRD §12 q982–q989

## Context

P79 attributes a lead (a new conversation with the business) and a conversion (an RSVP to a promoted
event) to a signed-in viewer's last valid click, inside `ads.attribution_window_hours`. P101c made an
organization an advertiser. §26's enterprise row adds three things that happen **off** the platform:
a conversion the advertiser's own systems see, a visit to a store, and a phone call. No document says
how any of them is matched to an ad.

## Decision

### 1. Credit a served unit, never a person

Every offline attribution is credited to **a served unit**: its campaign, placement and campaign day,
the `ad_daily_stats` row it counted on. A **valid** click on an organization's `enterprise` unit stores
a memo under the unit's id (`ads:cv:<impressionId>`) for the window plus the reporting lag: the
campaign, the organization, the placement, the day, the **location the unit was drawn as** (the brand's
drawn listing, or a Spotlight product's listing, now on `ImpressionRecord.locationId`), and when it was
clicked. It does not hold the viewer. An invalid click leaves no memo. Only organizations' campaigns
take part (q982). Creating a key or a number asks `enterprise.ads` on the route and
`ads_offline_attribution` (seeded off) in the service. Revoking, releasing and forwarding a call never
ask either.

### 2. The Conversion API

`POST /ads/conversions` is `@Public()`. The body is `{ unitId, conversionId, occurredAt }`. It is
signed with the outbound webhooks' recipe pointed the other way: `x-jeiger-signature: t=…,v1=…`,
HMAC-SHA256 over `"<t>.<raw body>"`, five minutes' tolerance. The key's id goes in
`x-jeiger-conversion-key`, so the server never tries one secret after another.

A conversion key is minted `acsec_…`, shown once and stored **sealed** (`CREDENTIAL_VAULT`, AAD
`ad_conversion_keys.secret`), because every report is verified with it. An organization may have at
most `maxConversionKeys` active keys.

The refusals:

- A signature, key, timestamp or revocation that does not verify is `invalid_signature` (401).
- A unit that is not one of this organization's clicked units is `unknown_unit` (422), whether it is
  invented, another advertiser's, or forgotten.
- A conversion outside the window is `outside_window` (422), with the `conversionTiming` verdict:
  `before_click`, `outside_window`, `late` or `in_future`.

`ad_offline_conversions.impression_id` is unique, so a unit converts once. `(organization_id,
external_id)` makes the advertiser's own id idempotent. Only a newly inserted row raises the `conv`
counter (q984).

### 3. Store Visits are check-ins that already exist

A reservation `arrived` or `seated`, or a waitlist party `seated`, is a check-in. It counts when it is
by the **signed-in account that clicked** (P79's per-account memo at the location, now carrying the
unit's id), at the **location the unit was drawn as**, inside the window. It credits the unit, through
the same unique key as a report. Nothing about where anybody was is read, and no row names the visitor.
"A redeemed offer" is not built, because nothing on the platform is one (q985).

### 4. Call tracking

A tracking number is bought for one campaign at one location it can be drawn as, through P99a's
`TelephonyRegistry`. `ReceptionistModule` now exports it, and `TelephonyAdapter.trackingWebhookUrl`
puts the webhook under the same public base, one segment deeper:
`/webhooks/voice/:provider/tracking/:event`. A unit drawn there carries `trackingPhone` (on `AdUnit`
and on the search and masonry cards' `ad`).

A call is verified by the provider's signature, counted once per provider call reference
(`ad_tracked_calls`) on the campaign's own day, and forwarded to the listing's public phone. The
caller's number is never stored. A number whose location has left, or whose listing shows no phone,
rejects the call. The daily `ads-billing` run releases the numbers of campaigns that have ended (q986).

### 5. What is left to the clients

Destinations are in-app pages, so no surface hands a unit's id to an advertiser's site yet. Drawing
`trackingPhone` is the clients' job too (q987).

**Built (TASK-101n, q987):** an organization's sponsored link carries `?jeiger_unit=<impressionId>` to its
in-app destination, the listing remembers it for the visit, and the listing's Website link hands it to the
brand's own site under the same name, which the brand reports back as `unitId`. A business's or an
organizer's unit hands nothing on. `trackingPhone` is a Call button on every card that carries it. The
helpers are `packages/contracts/src/ad-handoff.ts`, shared by the web and the phone.

## Consequences

- `GET /organizations/:id/ads/campaigns/:campaignId/attribution` and its admin twin report API
  conversions, store visits and calls by the campaign's day. The conversions are also inside the
  existing report's `conversions`.
- `OrganizationLocationFacts` gains `phone`, and `AdTrackingSchema` / `AdUnitSchema` gain an optional
  `trackingPhone`.
- TypeORM answers a bare `UPDATE … RETURNING` with `[rows, count]`. The store wraps every "did it
  change?" update in a CTE; the integration suite caught this.
