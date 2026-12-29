/**
 * `@jeiger/contracts` — the shapes every JEIGER deployable agrees on.
 *
 * `apps/api` validates requests with these schemas, `apps/web`,
 * `apps/business`, `apps/admin` and `apps/mobile` validate the same payloads
 * before sending them, and `apps/game` reads the same feature keys. A change
 * here is a change to the wire contract, so it is reviewed as one.
 *
 * Scope: schemas, keys and pure helpers only. No HTTP client, no database
 * access, no environment reads — those belong to the module that owns them.
 */

export * from './primitives.js';
export * from './errors.js';
export * from './pagination.js';
export * from './feature-keys.js';
export * from './entitlement.js';
export * from './entitlement-client.js';
export * from './plans.js';
export * from './event.js';
export * from './event-recurrence.js';
export * from './event-online.js';
export * from './event-calendar.js';
export * from './event-wire.js';
/* TASK-170 · `EVT-11`: the in-app invitee picker's wire. */
export * from './event-cohosts.js';
export * from './event-invitees.js';
export * from './event-participant-form.js';
export * from './canva.js';
export * from './invitation-style.js';
export * from './meetup-guests.js';
export * from './meetup-invitations.js';
export * from './greeting-cards.js';
/* P87b · `EVT-10`: after `event-wire.js`, whose `EventHostSchema` a template's
   content embeds. */
export * from './event-templates.js';
export * from './cost-share.js';
export * from './invitation.js';
export * from './proposals.js';
/* P86a · `RSVP-2`, `RSVP-3`: before `rsvp.js`, whose `RSVP_ERROR_CODES` is the
   union of its own codes and these two modules'. */
export * from './event-waitlist.js';
export * from './event-attendance.js';
/* P86b · `RSVP-4`: also before `rsvp.js`, and it reads `commerce.js` for the
   one discount arithmetic the platform has (`applyCoupon`). */
export * from './tickets.js';
/* P103a · `RSVP-5`: also before `rsvp.js`, which folds in its refusal codes. */
export * from './dues.js';
export * from './fundraising.js';
/* P100d · `NET-1`: before `rsvp.js`, whose questions and answers are its fields. */
export * from './registration-form.js';
export * from './rsvp.js';
export * from './domain-events.js';
export * from './config-scope.js';
export * from './config-keys.js';
export * from './flags.js';
export * from './flag-keys.js';
export * from './experiments.js';
export * from './certified-partners.js';
export * from './affiliates.js';
export * from './brands.js';
export * from './brand-rev-share.js';
export * from './brand-theme.js';
export * from './brand-storefront.js';
export * from './brand-mark.js';
export * from './data-licensing.js';
export * from './bee.js';
export * from './bee-presentation.js';
export * from './experiment-arms.js';
export * from './identity.js';
export * from './rbac.js';
export * from './admin-users.js';
export * from './eligibility.js';
export * from './geo.js';
export * from './taxonomy.js';
export * from './product-categories.js';
export * from './business-hours.js';
export * from './business.js';
export * from './business-actions.js';
export * from './listing-attributes.js';
export * from './business-page.js';
export * from './venue-booking.js';
export * from './venue-calendar.js';
export * from './venue-blocks.js';
export * from './venue-promos.js';
export * from './venue-manual-payment.js';
export * from './venue-extensions.js';
export * from './venue-waitlist.js';
export * from './venue-extras.js';
export * from './venue-leagues.js';
export * from './venue-pricing.js';
export * from './tournament-rulesets.js';
export * from './tournament-draws.js';
export * from './tournament-standings.js';
export * from './tournament-states.js';
export * from './tournament-records.js';
export * from './tournament-participant.js';
export * from './tournament-scoring.js';
export * from './tournament-elimination.js';
export * from './tournament-team-ties.js';
export * from './tournament-team-tie-views.js';
export * from './tournament-rosters.js';
export * from './tournament-golf.js';
export * from './tournament-bowling.js';
export * from './tournament-scorecards.js';
export * from './tournament-golf-match.js';
export * from './tournament-matching.js';
export * from './tournament-swiss.js';
export * from './tournament-rotating.js';
export * from './tournament-circuits.js';
export * from './tournament-offline.js';
export * from './tournament-ratings.js';
export * from './tournament-exports.js';
export * from './venue-quotes.js';
export * from './venue-rain-checks.js';
export * from './venue-tee-sheets.js';
export * from './venue-types.js';
export * from './venue-units.js';
export * from './group.js';
// P100a · `NET-1`: Pro Networks.
export * from './networks.js';
export * from './organizations.js';
export * from './organization-routing.js';
export * from './product.js';
// TASK-292 · `BIZ-12`: product types and their specifications (PDD §8.15).
export * from './product-specs.js';
// TASK-293 · `BIZ-12` B: unit price (PDD §8.15 B).
export * from './product-unit-price.js';
// TASK-296 · `BIZ-12` E: services — duration, price type (PDD §8.15 E).
export * from './product-service-terms.js';
// TASK-294 · `BIZ-12` C: variant axes and combinations (PDD §8.15 C).
export * from './product-variant-axes.js';
export * from './product-variants.js';
// TASK-295 · `BIZ-12` D: permits patterned on Shopee (PDD §8.15 D).
export * from './product-permits.js';
export * from './feed.js';
export * from './search.js';
export * from './search-discovery.js';
export * from './search-ranking.js';
export * from './search-semantic.js';
export * from './search-admin.js';
/* P87c · `EVT-10`: Instant Match reads `event-attendance.js` (the window
   arithmetic it reuses) and `rsvp.js` (which kinds have an attendee list),
   and is read *by* `dating.js`, so it comes before it. */
export * from './instant-match.js';
export * from './dating.js';
export * from './content-catalogs.js';
export * from './collections.js';
export * from './social.js';
export * from './messaging.js';
export * from './chat-safety.js';
export * from './reviews.js';
export * from './review-recognition.js';
export * from './media.js';
export * from './profile-fields.js';
export * from './profile-values.js';
export * from './badges.js';
export * from './mfa.js';
export * from './account-data.js';
export * from './profile.js';
export * from './profile-recommendation.js';
export * from './rps.js';
export * from './rps-view-state.js';
/* P84c · `AI-1`, `RPS-8`: the trash-talk bot's one line. Before `rps-room.js`,
   which reads its bound — and a leaf with no imports of its own, so it can be,
   which is the rule `ai-candidates.js` below exists to state. */
export * from './rps-ai.js';
export * from './rps-room.js';
export * from './rps-wire.js';
export * from './rps-projection.js';
export * from './rps-face-off.js';
export * from './rps-hand-pose.js';
export * from './rps-phone-arena.js';
/* TASK-211 · `RPS-5`: the loser confirms before anybody pays (PRD §12 q1338). */
export * from './rps-payment.js';
export * from './rps-standings.js';
export * from './game-telemetry.js';
export * from './notifications.js';
export * from './notification-templates.js';
/* P88a · `NOT-1`: organizer broadcasts. */
export * from './broadcasts.js';
/* P100e · `NET-1`: saved segments, the audience of a campaign. */
export * from './segments.js';
export * from './devices.js';
export * from './deep-links.js';
export * from './standard-schema.js';
export * from './trust.js';
export * from './fees.js';
export * from './commerce.js';
/* P92a · `MON-5`: which dimensions a ledger row must carry. */
export * from './revenue-attribution.js';
/* TASK-092b · `MON-3`: after `commerce.js`, whose `BillingSubscriptionSchema` it embeds. */
export * from './lifetime-plans.js';
/* TASK-092c · `MON-3`: the price book, after `plans.js` whose durations it reads. */
export * from './price-books.js';
export * from './revenue-streams.js';
export * from './organizer-pricing.js';
export * from './wallet.js';
/* P102a · `RPS-8`: the virtual-goods catalogue, its compliance guard and the coin ledger. */
export * from './virtual-goods.js';
/* P102b · `RPS-8`, `MON-1`: coin packs — what money buys, and what a reversal takes back. */
export * from './coin-packs.js';
/* P102c · `RPS-8`: what the shop, the inventory and the arena draw from the catalogue. */
export * from './virtual-goods-shop.js';
export * from './store-billing.js';
/* TASK-094i · the plan and wallet screens' rules, shared by the web and the phone. */
export * from './billing-presentation.js';
export * from './gifts.js';
export * from './ad-tracking.js';
export * from './ad-handoff.js';
export * from './ads.js';
// P101c · `ADS-3`: enterprise ads — contracts, products, invoicing terms (ADR-143).
export * from './ads-enterprise.js';
export * from './ads-attribution.js';
// P101g · `ADS-3`: audiences, retargeting and the creative engine (ADR-145).
export * from './ads-audiences.js';
export * from './ads-creatives.js';
export * from './ads-email.js';
export * from './ads-syndication.js';
export * from './ads-invoicing.js';
export * from './services.js';
export * from './reservations.js';
export * from './reservation-fees.js';
export * from './floor-rotation.js';
export * from './inbox-automation.js';
export * from './click-outs.js';
export * from './referral-lists.js';
export * from './organization-page.js';
export * from './payee-recoveries.js';
export * from './organization-results.js';
export * from './reply-drafts.js';
export * from './vouchers.js';
export * from './waitlist.js';
export * from './guest-manager.js';
export * from './guest-operations.js';
export * from './menus.js';
export * from './ordering-statements.js';
export * from './receptionist.js';
export * from './host.js';
export * from './restaurant-surfaces.js';
export * from './dashboard-links.js';
export * from './services-surfaces.js';
/* P94d · "Gift this" as the web and the phone draw it: the checkout path the
 * phone opens and the wishlist row rule. After `gifts.js` and `collections.js`. */
export * from './gift-surfaces.js';
export * from './guest-surveys.js';
export * from './settlements.js';
export * from './share-date.js';
export * from './verification.js';
export * from './location-spoof.js';
/* P85b · `TS-3`: the automated detectors' pure rules. After `trust.js`, whose
   `POLICY_FINDING_KINDS` the five text detectors are constrained to, and after
   `location-spoof.js`, which is the same row's detector that was built first. */
export * from './trust-detectors.js';
export * from './perceptual-hash.js';
export * from './pii.js';
export * from './ai.js';
export * from './staging-accounts.js';
export * from './event-comments.js';
/* TASK-132 · `HOME-9`: product comments, after `event-comments.js` whose vocabulary they reuse. */
export * from './product-comments.js';
export * from './group-discussions.js';
/* P88b · `SOC-4`: the Talk forum. */
export * from './forum.js';
/* TASK-104a · `SOC-3`: voice and video calls. */
export * from './calls.js';
/* TASK-104d · `SOC-3`: what a client knows about a call — the web's reducer, shared with the phone. */
export * from './call-view.js';
export * from './organizer-reputation.js';
export * from './admin-community.js';
/* P83a · `QA-1`: business Q&A and its RAG answer. After `event-comments.js`,
   whose post vocabulary it reuses rather than restates. */
export * from './qa.js';

/* The tag scheme all three AI families share (P84a, extracted at P84b). A leaf
   module with no imports of its own, which is what lets `search.ts` and
   `derived-text.js` read from it: the definitions started in `event-ai.js`,
   whose own import of `cost-share.js` was then dragged into the middle of this
   barrel's evaluation order by every file that wanted a tag. */
export * from './ai-candidates.js';

/* P84a · `AI-1`: what a model may answer about an event and about a gift. After
   `cost-share.js`, whose share checker the planner's split is validated by. */
export * from './event-ai.js';
export * from './gift-ai.js';

/* P84b · `AI-1`, `BIZ-6`, `INB-1`: the text a model writes when nobody asked —
   a business's digest and a lead's summary, both computed by a job and read
   back out of a column. */
export * from './derived-text.js';

/* P84c · `AI-1`, `PROF-4`: what a model may say about somebody's own profile
   and their own photographs. Reads `ai-candidates.js` and nothing else — the
   trash-talk bot's half is `rps-ai.js`, exported beside the room's wire because
   that is where its bound is read. */
export * from './profile-ai.js';

/* --- P56 · pure view logic shared by apps/web and apps/mobile ------------- */
export * from './zoned-time.js';
export * from './event-form.js';
export * from './event-occasions.js';
export * from './event-occasion-form.js';
export * from './event-create-kinds.js';
export * from './event-visibility.js';
export * from './occasion-guest-settings.js';
export * from './event-game-results.js';
export * from './event-game-venue.js';
export * from './event-date-poll.js';
export * from './invitation-form.js';
export * from './group-membership.js';
export * from './dating-visibility.js';
export * from './dating-presentation.js';
/* P84f · how a surface says what an AI feature answered. After `gift-ai.js`
   and `profile-ai.js`, whose answers its predicates read. */
export * from './ai-presentation.js';
export * from './dating-funnel.js';
/* P89 · `ANA-1`, `HOME-6`, `CS-9`, `MON-5`: the metric catalogue, the
   ingestion SDK and the read models' arithmetic. After `dating-funnel.js`,
   `proposals.js` and `profile-recommendation.js`, whose step lists it names. */
export * from './analytics.js';
export * from './analytics-presentation.js';

/* P90 · `CMS-1`: pages, legal documents, homepage bands, navigation,
   announcements and SEO — one document model, the visibility rule and the cache
   tags the API and `apps/web` share. The signature is `@jeiger/contracts/cms-crypto`. */
export * from './cms.js';
/* TASK-094h: the CMS and ad-slot drawing rules the web and the phone both apply. */
export * from './cms-presentation.js';
export * from './marketing-campaigns.js';

/* P91 · `INT-1`, `MON-3`: the public API — scopes, the four resources' record
   schemas, tiers, credentials, masking, the monthly rollup and the per-tier
   OpenAPI document. */
export * from './public-api.js';

/* TASK-107c · `MON-4`: SDK licensing — licences, their keys, the three engines
   as pure functions over the caller's input, and the per-engine rollup. After
   `dating.js`, `reviews.js` and `rps.js`, which it reads. */
export * from './sdk-billing.js';
export * from './sdk-licensing.js';

/* P91c · `INT-1`: the integration provider catalogue and its failover order,
   and outbound webhooks — topics, the projection of a domain event, the retry
   schedule. After `domain-events.js` and `ai.js`, which they read. The
   signature is `@jeiger/contracts/webhook-crypto`. */
export * from './integrations.js';
export * from './outbound-webhooks.js';

/* TASK-092g · `MON-2`, `PLAN-2`: feature map §39's value drivers — the ad-free
   conversion report, support tiers and their queue order. After `ads.js`. */
export * from './value-drivers.js';

/* TASK-092h · `MON-5`: ARPU/ARPPU, cohort LTV, a linear-trend forecast and the
   advertising invoice's CPC/CPM and per-market split — pure functions over rows. */
export * from './finance-analytics.js';

/* TASK-306, TASK-307 · `AUTH-1`: the product pictures in water on the sign-up and
   sign-in screens, web and phone. After the feed's card, which it reads. */
export * from './liquid-shapes.js';
export * from './showcase.js';
