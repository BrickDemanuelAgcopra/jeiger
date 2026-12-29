/**
 * Every mutating endpoint is gated, swept over the shipped router (`PLAN-2`,
 * PDD §6, §18; CLAUDE.md "Authorization").
 *
 * CLAUDE.md states the rule as *"`@Requires('event.create.date')` on every
 * mutating endpoint"*. Taken literally that is not satisfiable, and P35 is the
 * prompt that had to say so rather than leave a rule nothing enforced: `POST
 * /auth/login` has no principal to resolve a capability for, `POST
 * /webhooks/stripe` has no user at all, and `POST /collections` is a capability
 * feature map §29 sells no tier of — there is no feature key to name, and
 * inventing one would put a row in `entitlements` that every plan has to grant.
 *
 * So the rule this file enforces is the one the codebase already follows, with
 * the waivers moved out of thirty-three file headers and into one list:
 *
 * > **A mutating route carries `@Requires(<feature.key>)`, or
 * > `@RequiresPermission(<permission.key>)`, or appears in `GATE_WAIVERS` with
 * > a reason whose shape it matches.**
 *
 * The list is the point. A new mutating route is a test failure until somebody
 * decides which of the three it is, and the decision is then visible in one
 * place instead of being absent. The waiver is not a suppression either: each
 * reason carries an assertion about the route (`no-principal` routes must be
 * `@Public()`, `self-service` routes must *not* be), each waived handler must
 * still genuinely carry no gate — a route that gains one fails until its waiver
 * is removed — and the controller's own source file must document the decision,
 * which is the convention every one of them already kept.
 *
 * PRD §12 records the discrepancy with CLAUDE.md's wording as an open question.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isFeatureKey } from '@jeiger/contracts';

import { createApp } from '../src/bootstrap.js';
import {
  READ_METHODS,
  label,
  requiredKeys,
  sweepRoutes,
  type SweptRoute,
} from './support/route-sweep.js';

/**
 * Why a mutating route carries no capability and no permission.
 *
 * Eleven reasons, and each one asserts something about the route rather than only
 * labelling it — a waiver that could say anything would be a comment.
 *
 * - `no-principal` — the route *is* authentication. The pipeline's first
 *   question is which account is asking, and here there is not one yet. Every
 *   route waived for this reason must be `@Public()`.
 * - `signed-callback` — a third party or a mailed token is calling, verified
 *   inside the handler by signature. Also necessarily `@Public()`.
 * - `self-service` — an account acting on itself: its sessions, its second
 *   factors, its own personal data, its data-protection rights. A plan that
 *   could withhold these would be selling the ability to log out. Must be
 *   authenticated.
 * - `acquisition` — how an account *acquires* entitlements, or the business
 *   surface itself: subscribing, billing, payouts, claiming a listing. Gating
 *   these on a plan locks the door to the upgrade. Must be authenticated.
 * - `universal` — a capability every account holds, which feature map §29 sells
 *   no tier of: collections, reviews, friends, blocks, direct messages,
 *   uploads, reports. A feature key here would be a row every plan grants.
 *   Must be authenticated.
 * - `wallet` — the capability is metered by the consumables wallet (P68):
 *   feature map §29 sells a weekly allowance of it *and* §28 sells packs of
 *   it, so `@Requires(<key>)` would refuse a Free account the pack it bought
 *   at the `plan` step. The service asks `can()` through `WALLET.spend`, which
 *   refuses outright at `flag`/`geo`/`mode`/`role` and treats `plan`/`quota`
 *   as "no weekly grant". Must be authenticated, and the controller must say
 *   it spends through `WALLET`.
 * - `service-token` — another JEIGER deployable is calling, not a person
 *   (P58: `apps/game` tells the API a window closed, or that the fleet is up).
 *   There is no `Principal` to resolve a capability for, so the route is
 *   `@Public()` — and the assertion that makes this reason mean something is
 *   that it must *also* carry `@ServiceToken()`. A route that lost the guard
 *   while keeping `@Public()` fails here rather than quietly opening.
 * - `beacon` — a measurement a page reports on a reader's behalf (P79: a click
 *   on a sponsored unit; P89: a page view or a click on a business's phone,
 *   website or directions). Anybody may send one, signed in or not; a
 *   sponsored click's only credential is a server-minted token in the body
 *   (the impression id), and an analytics beacon has none and records nobody,
 *   so there is no principal to resolve a capability for and nothing to grant.
 *   Must be `@Public()`: a beacon that needed a session would lose every
 *   visitor's click.
 * - `device` — a business's own device is calling, not a person (P81: a
 *   restaurant's self check-in kiosk). There is no `Principal` to resolve a
 *   capability for, so the route is `@Public()` to the JWT guard; what makes
 *   this reason mean something is that the controller must carry `KioskGuard`
 *   — the device token *is* the authentication — and the service re-asks
 *   `can('kiosk')` on the business owner's plan at every request.
 * - `ai-prompt` — the route runs a registered `ai_prompts` prompt, and **that
 *   row's own `feature_key` is the gate**: `AiService` asks `can()`'s six steps
 *   with it before any provider is reached (ADR-034 §1). A route-level
 *   `@Requires(<key>)` would be a second gate that an operator editing the
 *   prompt could not see, and the two would disagree the first time somebody
 *   changed one. Must be authenticated, and — the assertion that makes this
 *   reason mean something, the `wallet` arrangement — the controller must say
 *   it runs through `AI_ENGINE`.
 * - `licence-key` — a licensee's server is calling an SDK engine with its
 *   licence key (TASK-107c, ADR-172 §6): no `Principal`, so the route is
 *   `@Public()` to the JWT guard, and §29's matrix sells no tier of an engine.
 *   What makes the reason mean something is that the route must be declared
 *   with `@SdkEngineRoute(engine)` — `SdkKeyGuard` is the whole of the
 *   authentication and asks the licence (in force, the engine covered, the
 *   licensee active) and the `sdk_licensing` flag on every call. The engines
 *   compute over the body and change nothing.
 */
type WaiverReason =
  | 'no-principal'
  | 'signed-callback'
  | 'self-service'
  | 'acquisition'
  | 'universal'
  | 'wallet'
  | 'service-token'
  | 'beacon'
  | 'device'
  | 'ai-prompt'
  | 'licence-key';

interface GateWaiver {
  readonly controller: string;
  /** `'all'` waives every mutating route on the controller; a list names them. */
  readonly handlers: 'all' | readonly string[];
  readonly reason: WaiverReason;
}

/**
 * The waivers, in full. Thirty-three controllers and one hundred and
 * twenty-one routes, which is what the sweep found when it was first written.
 *
 * Alphabetical by controller, because the only question a reader asks of this
 * list is "is mine in it?".
 */
const GATE_WAIVERS: readonly GateWaiver[] = [
  // P79 · `ADS-1`. A click on a sponsored unit. See `beacon` above.
  { controller: 'AdsController', handlers: ['click'], reason: 'beacon' },
  // P89 · `ANA-1`. Page views and clicks a surface reports. See `beacon` above.
  { controller: 'AnalyticsIngestController', handlers: ['events'], reason: 'beacon' },
  // TASK-339 · `MON-6`: a visitor's tap on a booking link — no account, no destination, 204 always.
  { controller: 'ClickOutsController', handlers: ['record'], reason: 'beacon' },
  // P106e · a click on an email ad unit: the send group's token is the only credential.
  { controller: 'EmailAdClicksController', handlers: ['click'], reason: 'beacon' },
  // P101p · a clicker asks for its unit's counter code; the unit id is the credential (q987).
  { controller: 'CounterCodesController', handlers: ['issue'], reason: 'beacon' },
  // P106c · following an affiliate link: the tracking code is the only credential.
  { controller: 'AffiliateClicksController', handlers: ['click'], reason: 'beacon' },
  // P106c · any account may be the one who followed a link, and claims it once signed in.
  { controller: 'AffiliateClicksController', handlers: ['claim'], reason: 'universal' },
  // Authentication. No principal exists until these answer.
  { controller: 'AuthController', handlers: 'all', reason: 'no-principal' },
  { controller: 'MfaController', handlers: 'all', reason: 'no-principal' },
  {
    controller: 'PhoneController',
    handlers: ['start', 'resend', 'registerByPhone'],
    reason: 'no-principal',
  },
  { controller: 'OauthController', handlers: ['start', 'callback'], reason: 'no-principal' },
  // P91 · the public API's client-credentials grant: exchanging a client's
  // secret for a token is authentication, of a server rather than a person.
  { controller: 'PublicOauthController', handlers: ['token'], reason: 'no-principal' },
  {
    controller: 'BusinessSubmissionsController',
    handlers: ['verify'],
    reason: 'no-principal',
  },

  // Signed callbacks: a Stripe signature and a mailed unsubscribe token.
  { controller: 'StripeWebhookController', handlers: 'all', reason: 'signed-callback' },
  // P78: Apple's signed payload and Play's Pub/Sub OIDC push, verified in full.
  { controller: 'StoreWebhookController', handlers: 'all', reason: 'signed-callback' },
  { controller: 'UnsubscribeController', handlers: 'all', reason: 'signed-callback' },
  // TASK-174 · Amazon SNS posting SES bounces and complaints: signature, certificate host, topic.
  { controller: 'SesEventsController', handlers: 'all', reason: 'signed-callback' },
  // P70 · `VER-1`. The ID provider's decision, verified by its HMAC over the raw body.
  { controller: 'VeriffWebhookController', handlers: 'all', reason: 'signed-callback' },
  // P97b · `RST-2`. A reply to a Guest Manager text, verified by Telnyx's Ed25519 over the raw body (TASK-111).
  { controller: 'TelnyxInboundController', handlers: 'all', reason: 'signed-callback' },
  // P99a · `AIP-1`: a telephony provider's voice webhooks, verified by the adapter's
  // signature over the configured URL. The business's add-on is asked per call inside.
  { controller: 'ReceptionistWebhookController', handlers: 'all', reason: 'signed-callback' },
  /*
   * P46 · `CS-5`. The invitation link: the caller may have no account, and
   * what authorises the answer is the mailed single-use token (hashed at rest,
   * bound to one participant, expiring), checked inside the handler.
   */
  { controller: 'InvitationsController', handlers: 'all', reason: 'signed-callback' },
  /*
   * TASK-173 · `RSVP-6`, `RSVP-7`. A Meetup's RSVP: answering as yourself is not
   * a tier of anything (the in-app invitation's rule); a share-link visitor's
   * email code *is* how they prove who is asking (`no-principal`, `@Public()`);
   * and their guest pass — 32 random bytes, only its SHA-256 at rest, expiring —
   * is checked inside the handler like the mailed invitation token.
   */
  { controller: 'MeetupGuestsController', handlers: ['answer'], reason: 'universal' },
  // TASK-223 · `RSVP-3`: a Meetup's door is `RSVP-3`'s, which no tier sells (q1343).
  {
    controller: 'MeetupGuestsController',
    handlers: ['scan', 'checkIn', 'undoCheckIn'],
    reason: 'universal',
  },
  {
    controller: 'MeetupGuestsController',
    handlers: ['emailCode', 'verify'],
    reason: 'no-principal',
  },
  // TASK-223: `qr` mints a guest's attendee code with the same pass (or a session).
  {
    controller: 'MeetupGuestsController',
    handlers: ['answerWithPass', 'qr'],
    reason: 'signed-callback',
  },
  /*
   * P77 · `CS-8`. The pay link: a payer invited by address has no account, and
   * what authorises the intent is the mailed token (hashed at rest, bound to
   * one share, rotated on every ask), checked inside the handler.
   */
  { controller: 'PayLinkController', handlers: 'all', reason: 'signed-callback' },

  // An account acting on itself.
  { controller: 'MeAccountController', handlers: 'all', reason: 'self-service' },
  // P70 · `GEO-3`. Coming home from Travel Mode: never gated, so a lapsed plan
  // cannot strand anybody in a city they left. `PUT` carries `@Requires('geo.travel_mode')`.
  { controller: 'MeDatingTravelController', handlers: ['clear'], reason: 'self-service' },
  { controller: 'MeAppealsController', handlers: 'all', reason: 'self-service' },
  // TASK-177 · `EVT-18`: disconnecting your own Canva account is never gated.
  { controller: 'CanvaController', handlers: ['disconnect'], reason: 'self-service' },
  // TASK-176 · `EVT-17`: deleting or withdrawing your own greeting card is never gated.
  {
    controller: 'GreetingCardsController',
    handlers: ['remove', 'withdraw'],
    reason: 'self-service',
  },
  /*
   * P76 · `HOME-5`. The recipient issuing a fresh code for a gift somebody
   * else paid for, and the sender cancelling their own unredeemed gift under
   * `gift.refund_rules` — switching `gift_this` off must not trap either.
   */
  { controller: 'MeGiftsController', handlers: ['code', 'cancel'], reason: 'self-service' },
  /*
   * TASK-338 · `PAY-4`. Buying a merchant voucher is a purchase every account
   * may make: §29 sells no tier of it, and the switch is `voucher.rules` plus a
   * `voucher_fee` row, asked in `VoucherService.buy`. Confirming a payment and
   * showing a code are the buyer acting on a voucher already theirs — turning
   * vouchers off must not strand one that was paid for. Asking for a refund
   * (TASK-338, PRD §12 q1522) is the same: whether it may be asked is
   * `voucher.rules.refundRequestDays`, judged in `VoucherService.requestRefund`.
   */
  { controller: 'VouchersController', handlers: ['purchase'], reason: 'universal' },
  {
    controller: 'VouchersController',
    handlers: ['confirm', 'code', 'requestRefund'],
    reason: 'self-service',
  },
  /*
   * P77 · `CS-8`, `PAY-3`. Paying a share you already agreed to owe: a plan or
   * a flag that could withhold it would strand the venue and the other payers.
   */
  { controller: 'MeSettlementsController', handlers: ['intent'], reason: 'self-service' },
  /*
   * P106d · `MON-3`. Saying yes or no to being counted in licensed datasets is a
   * data-protection choice about the account's own activity (q1117).
   */
  { controller: 'MeDataLicensingController', handlers: ['set'], reason: 'self-service' },
  /*
   * P65 · `DATE-2`. The basic filters — age, distance, verified, languages,
   * similar interests — are a self-service preference with no catalogued key;
   * the advanced route beside it carries `@Requires('filters.advanced')`.
   */
  { controller: 'MeDatingFiltersController', handlers: ['updateBasic'], reason: 'self-service' },
  /*
   * P66 · `DATE-1`. A like or a pass: feature map §29 sells no tier of a
   * swipe — what it sells is the ceiling (`dating.daily_like_quota`) and the
   * way past it (`dating.likes.unlimited`), both asked service-side in
   * `LikeQuotaService` because a pass and a like share one route and only
   * one is metered. `backtrack` beside it carries `@Requires('dating.backtrack')`.
   */
  /*
   * P87a · `EVT-10`. An organizer buying, listing and cancelling a boost of
   * their own event. §29's matrix sells no tier of "may boost an event", so a
   * feature key would refuse *everybody* at `can()`'s `plan` step (q543), and
   * `ads.campaigns` cannot stand in: it is `audience: ['business']` and an
   * organizer is a person. The capability is the `event_boost` flag on top of
   * `ads`, asked in `PromotionService.purchaseAsOrganizer` — and asked only on
   * the buy, because a switch turned off must stop new purchases rather than
   * strand the money somebody already spent. Who may buy is the event's
   * organizer, decided through `EVENT_BOOKINGS`.
   */
  { controller: 'MeAdsController', handlers: 'all', reason: 'universal' },
  /*
   * TASK-092g · `PLAN-2`. Every account may ask for help; `support.priority`
   * decides the queue, never whether (feature map §39 "support-tier routing").
   * The `support_requests` flag is asked in `SupportRequestService.file`.
   */
  { controller: 'MeSupportRequestsController', handlers: 'all', reason: 'universal' },
  { controller: 'MeDatingSwipesController', handlers: ['swipe'], reason: 'universal' },
  /*
   * P71 · `DATE-7`. Snoozing: feature map §29 sells no tier of Snooze (it is
   * behind the `snooze_mode` flag, asked in the service). Waking and turning
   * Incognito off are never gated — a lapsed plan or a flag switched off must
   * not strand anybody hidden. `PUT …/incognito` carries
   * `@Requires('dating.incognito')`.
   */
  { controller: 'MeDatingVisibilityController', handlers: ['snooze'], reason: 'universal' },
  {
    controller: 'MeDatingVisibilityController',
    handlers: ['unsnooze', 'incognitoOff'],
    reason: 'self-service',
  },
  /*
   * P67 · `DATE-4`. Ending a match: feature map §29 sells no tier of leaving
   * a relation, and a person who could not unmatch would be held in one.
   * `extend` and `rematch` beside it carry `@Requires('dating.extend')` and
   * `@Requires('dating.rematch')`.
   */
  /*
   * P70 · `VER-1`. "Ask match to verify" is a safety request no plan sells;
   * once per match, only while the match is active.
   */
  {
    controller: 'MeDatingMatchesController',
    handlers: ['unmatch', 'requestVerification'],
    reason: 'universal',
  },
  /*
   * P87c · `EVT-10`. Instant Match: feature map §29's matrix sells no tier of
   * it, so a feature key would refuse every account at `can()`'s `plan` step
   * rather than gate anything (q543). The capability is the `instant_match`
   * flag, asked by `InstantMatchService` at both acts that begin something —
   * minting a code and scanning one — in the caller's own context; what
   * bounds the rest is the event's own rules, both people's Date Mode and
   * both people's places on the attendee list.
   */
  { controller: 'EventDatingCodeController', handlers: 'all', reason: 'universal' },
  { controller: 'InstantMatchController', handlers: 'all', reason: 'universal' },
  /*
   * P105b · `DATE-7`. Dates powered by Bee: §29's matrix sells no tier of it
   * (q543, again), so the capability is the pilot — the `bee` arm of the
   * `bee_pilot` experiment, inside the flag's invite list and countries —
   * asked by `BeePilotGate` in `BeeService` before an answer is saved or a
   * proposal accepted. Declining is never gated (a way out, P69's revoke).
   */
  { controller: 'MeDatingBeeController', handlers: ['answer', 'respond'], reason: 'universal' },
  /*
   * P87d · `PROF-6`. Recommending a profile: §29's matrix sells no tier of it
   * either (q543, eighth sighting), so the capability is the
   * `profile_recommendations` flag, asked by `ProfileRecommendationService` at
   * the two acts that begin something — minting a link and accepting one.
   *
   * `MyRecommendationsController.revoke` asks **neither**, and that is the
   * point: turning a capability off must stop new introductions, not strip
   * somebody of the ability to withdraw one they already made (P69's rule for
   * the Share Date revoke, restated).
   */
  { controller: 'ProfileRecommendationController', handlers: 'all', reason: 'universal' },
  { controller: 'MyRecommendationsController', handlers: 'all', reason: 'universal' },
  { controller: 'RecommendationLinkController', handlers: 'all', reason: 'universal' },
  /*
   * P88a · `NOT-1`, `SOC-4`. Organizer broadcasts: §29's matrix sells no tier
   * of messaging your own members, so a feature key would refuse every
   * organizer at `plan` (q543, ninth sighting). `BroadcastService` asks the
   * `organizer_broadcasts` flag at the acts that begin something (preview,
   * send, export) and the subject owner's rule at every route —
   * `permission.group.broadcast` at a group, an editor or host at an event —
   * through the source the owner registered. Only `send` mutates.
   */
  { controller: 'BroadcastsController', handlers: ['send'], reason: 'universal' },
  /*
   * P100e · `NET-1`. Saved segments, the audience of a campaign: §29 sells no
   * tier of segmentation either (q933), so the broadcasts' waiver for the
   * broadcasts' reason. `SegmentService` asks the `broadcast_segments` flag at
   * save, change and count, and the subject owner's `mayBroadcast` at every
   * route. `countDraft` is a `POST` only because the rules are a body.
   */
  {
    controller: 'SegmentsController',
    handlers: ['create', 'countDraft', 'update', 'remove'],
    reason: 'universal',
  },
  /*
   * P83b · `SRCH-2`. Voice search: feature map §5 row 3 gives the consumer
   * "Use" and §29's matrix sells no tier of it, so a feature key would refuse
   * every account at `can()`'s `plan` step rather than gate anything — P83a's
   * rule, written out in `AiGateKey`. What bounds it instead is on the route
   * and checkable: it is the one handler on `SearchController` that is *not*
   * `@Public()` (a transcription is a per-call vendor charge on a recording
   * nothing can cache, so an anonymous route would be a money faucet) and it
   * carries `@AiThrottle()`.
   */
  { controller: 'SearchController', handlers: ['voiceSearch'], reason: 'universal' },
  /*
   * P68 · `DATE-5`. SuperSwipe, Note and Spotlight spend a wallet credit —
   * this week's allowance or a purchased pack — through `WALLET.spend`, which
   * asks `can()` itself. See `wallet` above.
   */
  {
    controller: 'MeDatingConsumablesController',
    handlers: ['superswipe', 'note', 'spotlight'],
    reason: 'wallet',
  },
  { controller: 'MeDatingModeController', handlers: 'all', reason: 'self-service' },
  { controller: 'MeDevicesController', handlers: 'all', reason: 'self-service' },
  { controller: 'MeImpersonationController', handlers: 'all', reason: 'self-service' },
  // P90 · `CMS-1`. Accepting the platform's own terms: a plan that could
  // withhold it would be selling the right to agree.
  { controller: 'MeLegalController', handlers: 'all', reason: 'self-service' },
  { controller: 'MeMfaController', handlers: 'all', reason: 'self-service' },
  { controller: 'MeNotificationPreferencesController', handlers: 'all', reason: 'self-service' },
  { controller: 'MeNotificationsController', handlers: 'all', reason: 'self-service' },
  /*
   * P84c narrowed this from `'all'`: `guidance` and `photoInsights` carry
   * `@Requires('photo.insights')`, because §29's matrix does sell "photo
   * insights" even though it sells nothing called "edit your own profile".
   * Listing the rest by name is what makes a *third* AI route added here fail
   * the sweep until somebody decides whether it is gated.
   */
  {
    controller: 'MeProfileController',
    handlers: ['update', 'putValue', 'setVisibility', 'removeValue'],
    reason: 'self-service',
  },
  { controller: 'MeSpotifyController', handlers: 'all', reason: 'self-service' },
  { controller: 'SessionsController', handlers: 'all', reason: 'self-service' },
  {
    controller: 'PhoneController',
    handlers: ['startVerification', 'verifyPhone'],
    reason: 'self-service',
  },
  {
    controller: 'OauthController',
    handlers: ['startLink', 'completeLink', 'unlink'],
    reason: 'self-service',
  },
  /*
   * P49 · `EVT-8`, `EVT-9`. An account attaching or removing its own Zoom or
   * Google Calendar account, and issuing or revoking its own calendar feed
   * credential — the `OauthController` link waiver.
   */
  { controller: 'IntegrationsController', handlers: 'all', reason: 'self-service' },
  { controller: 'CalendarFeedController', handlers: ['rotate', 'revoke'], reason: 'self-service' },

  // Acquiring entitlements, or the business surface itself.
  { controller: 'MeBillingController', handlers: 'all', reason: 'acquisition' },
  { controller: 'MePayoutsController', handlers: 'all', reason: 'acquisition' },
  { controller: 'MeSubscriptionsController', handlers: 'all', reason: 'acquisition' },
  // P78: recording what the App Store or Play already sold — a plan or a pack.
  { controller: 'MeStoreController', handlers: 'all', reason: 'acquisition' },
  // P70 · `VER-2`. Being verified as an organizer is standing an account
  // acquires, like claiming a listing — a plan cannot sell the door to itself.
  { controller: 'MeOrganizerVerificationController', handlers: ['submit'], reason: 'acquisition' },
  {
    controller: 'BusinessSubmissionsController',
    handlers: ['submit', 'resend', 'withdraw'],
    reason: 'acquisition',
  },

  // Capabilities every account holds.
  { controller: 'BlocksController', handlers: 'all', reason: 'universal' },
  { controller: 'BusinessReportsController', handlers: ['report'], reason: 'universal' },
  { controller: 'CollectionsController', handlers: 'all', reason: 'universal' },
  { controller: 'ConversationsController', handlers: 'all', reason: 'universal' },
  { controller: 'EventDraftsController', handlers: ['remove'], reason: 'universal' },
  // TASK-105a · `FLAG-1`. Records that the caller was shown their own arm: the server computes
  // the arm, the route grants nothing, and every account may be counted (ADR-160).
  { controller: 'ExperimentsController', handlers: ['expose'], reason: 'universal' },
  { controller: 'FollowsController', handlers: 'all', reason: 'universal' },
  { controller: 'FriendsController', handlers: 'all', reason: 'universal' },
  /*
   * P42 · `GRP-2`. Belonging to a group is not a tier of anything: feature map
   * §10's Consumer column reads "Join, browse", and §29 sells no plan that
   * gates it. A feature key here would be a row every plan has to grant and a
   * permission would be one every account has to hold. *Creating* a group is
   * gated — `POST /groups` carries `@Requires('groups.max')` — and everything
   * an organizer does to one carries `@RequiresPermission(…, { scopeParam:
   * 'groupId' })`; these two are the person acting on their own membership.
   */
  { controller: 'GroupMembersController', handlers: ['join', 'leave'], reason: 'universal' },
  /*
   * P50 · `GRP-4`. Taking part in the discussions of a group you belong to —
   * posting, replying, liking, following, reporting, editing or deleting what you
   * wrote — is the `join` waiver's reasoning: §29 sells no tier of it, and
   * belonging is a membership row the service reads. Locking, removing and the
   * report queue carry `@RequiresPermission('permission.discussion.moderate')`.
   */
  {
    controller: 'GroupDiscussionsController',
    handlers: [
      'create',
      'update',
      'delete',
      'reply',
      'like',
      'unlike',
      'follow',
      'unfollow',
      'report',
    ],
    reason: 'universal',
  },
  {
    controller: 'GroupDiscussionRepliesController',
    handlers: ['update', 'delete', 'like', 'unlike', 'report'],
    reason: 'universal',
  },
  /*
   * P43 · `EVT-3`, `EVT-6`. What a plan sells is *making* and *publishing* an
   * event — `POST /events`, `/copy` and `/publish` carry `@Requires`. Changing,
   * cancelling, archiving, restoring or deleting what you already made, and
   * managing its guest list, are not sold separately: a lapsed plan must not
   * leave an organizer unable to cancel. Each is still authorised by
   * `EventAccess.loadEditable` (organizer, or `permission.event.edit` at the
   * group), bounded by `event.max_participants` and a fail-closed daily throttle.
   */
  {
    controller: 'EventsController',
    handlers: ['update', 'cancel', 'archive', 'restore', 'remove'],
    reason: 'universal',
  },
  { controller: 'EventParticipantsController', handlers: ['add', 'remove'], reason: 'universal' },
  // TASK-240 · `EVT-21`. How an event already made uses its venue: an edit, for the reason above.
  { controller: 'EventVenueSetupController', handlers: ['write'], reason: 'universal' },
  { controller: 'EventOccasionController', handlers: ['write'], reason: 'universal' },
  { controller: 'EventVisibilityController', handlers: ['write'], reason: 'universal' },
  { controller: 'EventGameResultsController', handlers: ['enter', 'confirm'], reason: 'universal' },
  { controller: 'EventDatePollController', handlers: ['set', 'vote', 'pick'], reason: 'universal' },
  { controller: 'MeetupInvitationsController', handlers: ['inviteAsGuest'], reason: 'universal' },
  // TASK-241c · `EVT-22`. Holding the courts of the venue the event already chose.
  { controller: 'EventVenueHoldController', handlers: ['hold', 'release'], reason: 'universal' },
  // TASK-241d · `EVT-22`. Paying the venue the event already chose.
  { controller: 'EventVenuePaymentController', handlers: ['pay'], reason: 'universal' },
  // TASK-282: sending a QR payment's proof is the organizer finishing the same payment.
  { controller: 'EventVenuePaymentProofController', handlers: ['send'], reason: 'universal' },
  // TASK-243m · `RST-6`. Booking and paying, week by week, the venue the series already chose.
  {
    controller: 'EventVenueLeagueController',
    handlers: ['start', 'cancel'],
    reason: 'universal',
  },
  /*
   * TASK-244b · `TRN-1`. Running a published tournament — registration, the draw,
   * seeds, staff — passes on its completion grant when the organizer's plan has
   * lapsed (PRD §12 q1358), so `TournamentGate.assertMayRun` asks
   * `can('tournament.create')` in the service and lets only a `plan` refusal
   * through for a tournament with a grant; `@Requires` would refuse it outright.
   * Cancelling asks ownership alone (the `AttendeesController` argument). Drafting
   * and publishing carry `@Requires('tournament.create')` / `tournaments.per_month`.
   */
  {
    controller: 'TournamentsController',
    handlers: [
      'openRegistration',
      'closeRegistration',
      'lockDraw',
      'cancel',
      'setSeed',
      'addStaff',
      'removeStaff',
    ],
    reason: 'universal',
  },
  /*
   * TASK-244b · `TRN-4`. Entering a tournament is no tier's capability (§29 sells
   * running one), so a key would refuse every player at `plan` (q543); the
   * `tournaments` flag and the sport's are asked in `TournamentRegistrationService`.
   * TASK-244i: `claim` (an emailed partner invitation, by its token) is the same
   * act — accepting an invitation — so the controller-wide waiver covers it.
   * `DELETE …/divisions/:divisionId` is on `TournamentsController` and carries
   * `@Requires('tournament.create')`, so it needs no entry.
   */
  { controller: 'TournamentEntriesController', handlers: 'all', reason: 'universal' },
  /*
   * TASK-244c · `TRN-5`. Marking offline money by hand is a run act: the
   * organizer passes on the completion grant (`assertMayRun`) and a director,
   * who holds no plan, on their `tournament_staff` row and the tournaments
   * flags — `@Requires` would refuse both at `plan`. The card checkout is on
   * `TournamentEntriesController`, waived above: paying to enter is no tier's.
   */
  { controller: 'TournamentPaymentsController', handlers: 'all', reason: 'universal' },
  /*
   * TASK-244d · `TRN-6`, `TRN-7` (q1370). Scoring, rulings, corrections, calls and
   * courts run a published tournament: the organizer passes on its completion
   * grant (`assertMayRun`), a director or scorer acts on their `tournament_staff`
   * row with the tournaments flags on in their own context, and a player scoring
   * their own match is no tier's capability — `@Requires` would refuse all three
   * at `plan`.
   */
  { controller: 'TournamentMatchesController', handlers: 'all', reason: 'universal' },
  /*
   * TASK-246 · `TRN-6` (q1384). A tournament's shared-floor court groups are part of
   * running its schedule: the organizer on the completion grant, a director on
   * their staff row — the matches controller's reasoning above. (The roster
   * routes are on `TournamentEntriesController`, waived above: the organizer's path
   * asks `assertMayRun` in `TournamentRosterService`, a captain's is entering.)
   */
  { controller: 'TournamentCourtGroupsController', handlers: 'all', reason: 'universal' },
  /*
   * TASK-247 · `TRN-3`, `TRN-10` (q1388–q1394). A golf or bowling division's course,
   * start lists, cards and stepladder are running a published tournament: the organizer
   * on the completion grant (`assertMayRun` in `TournamentScorecardService`), a director
   * or scorer on their staff row, a player recording their own card (no tier's
   * capability, q543) — the matches controller's reasoning above. The leaderboard is on
   * `TournamentLeaderboardPublicController`, `@Public()` and read-only.
   */
  { controller: 'TournamentScorecardsController', handlers: 'all', reason: 'universal' },
  /*
   * TASK-247b · `TRN-6`, `TRN-10`, `RST-7` (q1408, q1412). A golf match-play card is scoring
   * (staff, or a player of either side — no tier's capability, q543), and asking a course to
   * keep a round's tee sheet is running a published tournament (the organizer on the
   * completion grant, `assertMayRun` in `TournamentVenueHoldService`, or a director); the
   * `tournament_venue_holds` flag is asked in the service. The matches controller's reasoning.
   */
  { controller: 'TournamentGolfMatchController', handlers: 'all', reason: 'universal' },
  /*
   * TASK-248 · `TRN-3`, `TRN-6`, `TRN-7` (q1396, q1402). Pairing a Swiss round is running a
   * published tournament (the organizer on the completion grant through `assertMayRun` in
   * `assertTournamentDirector`, or a director on their staff row), and replaying or
   * reconciling scores queued offline is scoring — no tier's capability (q543), the
   * matches controller's reasoning above. The flags (`tournaments_swiss`,
   * `tournaments_offline_scoring`) are asked in the services. The Swiss table is on
   * `TournamentSwissPublicController`, `@Public()` and read-only. Circuits carry
   * `@Requires('tournament.create')` and need no waiver.
   */
  { controller: 'TournamentSwissController', handlers: 'all', reason: 'universal' },
  { controller: 'TournamentOfflineScoresController', handlers: 'all', reason: 'universal' },
  /*
   * TASK-248a · `TRN-3` (q1420). Generating a rotating-partner round is running a published
   * tournament, the Swiss pairing's reasoning above; `tournaments_rotating` is asked in the
   * service. The table is on `TournamentRotatingPublicController`, `@Public()` and read-only.
   */
  { controller: 'TournamentRotatingController', handlers: 'all', reason: 'universal' },
  /*
   * TASK-245b · `TRN-3`, `TRN-10` (q1441). Recording a rubber of a table tennis team tie is
   * scoring (staff, or a player of either team — no tier's capability, q543), the golf
   * match card's reasoning above; `tournaments_team_ties` is asked in the service.
   */
  { controller: 'TournamentTieController', handlers: 'all', reason: 'universal' },
  /*
   * TASK-244h · `TRN-5` (q1363). An organizer paying their own offline-fee bill
   * on their saved card is billing: a lapsed plan or a switched-off flag must
   * never keep anybody past due, so it is gated on nothing but the session.
   */
  { controller: 'MeTournamentsController', handlers: ['payFeeBill'], reason: 'acquisition' },
  // TASK-243o · `RST-6`. Lengthening the booking the venue already accepted for the event.
  { controller: 'EventVenueExtensionsController', handlers: ['extend'], reason: 'universal' },
  // TASK-243n · `RST-6`. Waiting for, and claiming, lanes at the venue the event already chose.
  {
    controller: 'EventVenueWaitlistController',
    handlers: ['join', 'leave', 'claim'],
    reason: 'universal',
  },
  // TASK-243e · `RST-4`. Answering the quote the venue sent on the organizer's own request.
  {
    controller: 'EventVenueQuoteController',
    handlers: ['accept', 'decline'],
    reason: 'universal',
  },
  /*
   * P87b · `EVT-10`. The same split one feature further out: `POST
   * /me/event-templates` and `…/:id/apply` carry
   * `@Requires('event.create.template')` — authoring a blueprint and using one
   * are what §29 sells as "Pro templates" — while saving the next version of
   * something you already made, and deleting it, are not sold separately, for
   * `EventsController`'s reason above. Both are authorised by ownership, and
   * every refusal to reach somebody else's template is a 404.
   */
  {
    controller: 'MeEventTemplatesController',
    handlers: ['save', 'remove'],
    reason: 'universal',
  },
  /*
   * P46 · `CS-5`. Answering an invitation you were sent — approve, decline,
   * counter-propose — is not a tier of anything: §29 sells making events, and a
   * lapsed plan must not leave somebody unable to decline. The session must
   * name a participant on the event, or it is a 404.
   */
  { controller: 'MyInvitationController', handlers: ['respond'], reason: 'universal' },
  /*
   * TASK-171 · `EVT-14`. Accepting or declining an invitation to co-host, and
   * leaving: a person answering for themself, the rule above. The creator's own
   * routes (invite, remove, hand over) carry `@Requires('event.cohosts')`; these
   * ask `meetup_cohosts` in `CohostService` and are a 404 without a pending or
   * accepted row of the caller's own.
   */
  {
    controller: 'CohostsController',
    handlers: ['accept', 'decline', 'leave'],
    reason: 'universal',
  },
  /*
   * P48 · `RSVP-1`. Saying Yes, Maybe or cancelling is a person acting on their
   * own attendance, which §29 sells no tier of (the `GroupMembersController.join`
   * waiver); adding, removing and editing guest counts manage a list the
   * organizer already opened, and a lapsed plan must not leave them unable to take
   * somebody off (the `EventParticipantsController` waiver). What §29 does sell
   * is gated: capacity on `PUT …/rsvp-settings` (`@Requires('attendees.max')`),
   * forms (`registration.forms`) and the full list (`attendee_list.full`).
   */
  { controller: 'RsvpController', handlers: ['respond', 'cancel'], reason: 'universal' },
  {
    controller: 'AttendeesController',
    handlers: ['add', 'updateGuests', 'remove'],
    reason: 'universal',
  },
  /*
   * P86a · `RSVP-2`, `RSVP-3`. §29's matrix sells no tier of "may queue for an
   * event" or "may be checked in", so a feature key here would refuse
   * **everybody** at `can()`'s `plan` step rather than gate anything (the q543
   * rule). What a plan does sell inside the queue is `waitlist.priority` — the
   * *weighting* — which is asked where the order is decided, and what gates the
   * two capabilities is a flag (`event_waitlist`, `qr_checkin`), asked in the
   * service because neither gates a feature key (the P82b rule).
   *
   * Minting your own code and reading your own history are your own attendance;
   * the organizer's routes are the `AttendeesController` waiver's argument — a
   * lapsed plan must not leave somebody unable to work a door they are standing
   * at. Each is still bounded by `EVENT_RSVPS.visibleTo` or `roleOf`, the
   * scanner window, and capacity under the event's advisory lock.
   */
  { controller: 'RsvpController', handlers: ['qr'], reason: 'universal' },
  {
    controller: 'EventWaitlistController',
    handlers: ['join', 'leave', 'offer', 'reorder', 'removeEntry'],
    reason: 'universal',
  },
  { controller: 'EventCheckInsController', handlers: ['scan'], reason: 'universal' },
  { controller: 'EventAttendanceController', handlers: ['mark'], reason: 'universal' },
  /*
   * P86b · `RSVP-4`. The organizer's half **is** gated: every route on
   * `EventTicketCatalogueController` that changes what is on sale carries
   * `@Requires('event.ticketing')`, which §29's matrix sells and the
   * `event_ticketing` flag gates.
   *
   * **Buying is not.** §29 sells no tier of "may buy a ticket", so a feature key
   * on the checkout would refuse every buyer at `can()`'s `plan` step rather
   * than gate anything (the q543 rule again) — `TicketCheckoutService` asks the
   * flag itself in the buyer's own context, which is what makes switching
   * ticketing off in one country stop sales there. What §29 does sell on the
   * buyer's side is `fee.exempt`, asked where the fee is decided.
   *
   * Refunding is the `AttendeesController` waiver's argument once more: a lapsed
   * plan must not leave an organizer unable to give somebody their money back.
   */
  {
    controller: 'EventTicketsController',
    handlers: ['quote', 'order', 'refund'],
    reason: 'universal',
  },
  /*
   * P103a · `RSVP-5`. §29 sells dues — the organizer's capability to charge
   * them — and every route that changes what is charged carries
   * `@Requires('group.dues')`. Paying dues is no tier's capability, so a key on
   * the member's routes would refuse every member at `can()`'s plan step;
   * `DuesMemberService` asks `member_dues` itself, in the member's context
   * (ADR-150 §2, ADR-104 §9's reason).
   */
  {
    controller: 'GroupDuesController',
    handlers: ['subscribe', 'pay', 'cancel'],
    reason: 'universal',
  },
  /*
   * P103b · `RSVP-5`. §29 sells running a fundraiser (`event.create.fundraising`,
   * on `PUT …/manage/campaign`). Giving and pledging are no tier's capability,
   * so `FundraisingDonorService` asks the `fundraising` flag in the donor's own
   * context; closing early and refunding carry no key because switching
   * fundraising off must stop new money, never strand money already given
   * (ADR-151 §2, the P85d rule).
   */
  {
    controller: 'EventFundraisingController',
    handlers: ['donate', 'pledge', 'withdrawPledge'],
    reason: 'universal',
  },
  {
    controller: 'EventFundraisingManageController',
    handlers: ['close', 'refund'],
    reason: 'universal',
  },
  /*
   * P49 · `EVT-8`, `EVT-9`. What §29 sells is gated: making an event repeat is
   * `PUT …/recurrence` (`@Requires('event.recurring')`), and an online or hybrid
   * format is asked of `can()` in the service wherever it is written. Clearing a
   * draft's rule, editing or cancelling a series and creating the Zoom meeting
   * for an event you run change what you already made (the `EventsController`
   * waiver); saving an event is a bookmark every account has (the collections
   * waiver). Each is authorised by `EventAccess` in the service.
   */
  {
    controller: 'EventSeriesController',
    handlers: ['clearRule', 'updateSeries', 'cancelSeries'],
    reason: 'universal',
  },
  { controller: 'EventOnlineController', handlers: 'all', reason: 'universal' },
  { controller: 'SavedEventsController', handlers: 'all', reason: 'universal' },
  /*
   * P50 · `EVT-9`, `SOC-4`. Commenting, liking, reporting and joining the chat of
   * an event you attend are things every account does, which §29 sells no tier
   * of (the reviews and messaging waivers); removing a comment and deciding a
   * report on your own event is running what you made (the `EventsController`
   * waiver), authorised by `EventAccess.loadEditable` in the service.
   */
  { controller: 'EventCommentsController', handlers: 'all', reason: 'universal' },
  { controller: 'EventCommentController', handlers: 'all', reason: 'universal' },
  { controller: 'EventCommentReportsController', handlers: 'all', reason: 'universal' },
  // TASK-132 · `HOME-9`: product comments — §29 sells no tier of commenting,
  // liking or reporting; the `product_comments` flag is asked in the service.
  { controller: 'ProductCommentsController', handlers: 'all', reason: 'universal' },
  { controller: 'ProductCommentController', handlers: 'all', reason: 'universal' },
  { controller: 'EventChatController', handlers: 'all', reason: 'universal' },
  { controller: 'GalleryController', handlers: 'all', reason: 'universal' },
  { controller: 'MediaController', handlers: 'all', reason: 'universal' },
  { controller: 'ProductsController', handlers: 'all', reason: 'universal' },
  { controller: 'ReportsController', handlers: 'all', reason: 'universal' },
  { controller: 'ReviewsController', handlers: 'all', reason: 'universal' },
  /*
   * P69 · `DATE-6`. Share Date is a safety feature feature map §29 sells no tier
   * of: minting a link and taking it back. The gate is the `share_date` flag
   * (its targeting is the "geo flag") and "a dater of a confirmed Date Event",
   * both asked by `DateShareService`; revoking is never gated at all.
   */
  { controller: 'ShareDateController', handlers: ['create', 'revoke'], reason: 'universal' },
  /*
   * P70 · `VER-1`, `GEO-3`. Selfie and ID verification are safety features
   * §29 sells no tier of — each kind is behind its flag, asked by the service —
   * and reporting the device's position is not a capability at all.
   */
  {
    controller: 'MeVerificationController',
    handlers: ['startPhoto', 'startId'],
    reason: 'universal',
  },
  { controller: 'MeLocationController', handlers: ['report'], reason: 'universal' },
  /*
   * P58 · `RPS-3`, `RPS-6`.
   *
   * A pick is made by one of the two people already in a game. Gating it on
   * `rps.challenge` would refuse the *challengee* — who never chose the scheme
   * and may be on a plan without the key — trapping them in a game they cannot
   * play and an event that cannot confirm. An `rps.play` key would be a row
   * every plan has to grant (TASK-057 q328). The authorisation that matters is
   * the seat check the controller performs.
   */
  { controller: 'GamesController', handlers: 'all', reason: 'universal' },
  /*
   * TASK-211 · `RPS-5` (PRD §12 q1338, the operator's amendment e). Yes, No,
   * a split and Cancel the date each **answer a result**, as a pick plays a
   * game already started: `rps.challenge` would refuse the invitee — who never
   * chose the scheme — the only way to decline paying. The service lets only
   * the person a row names answer it (409 otherwise), with an Idempotency-Key.
   */
  {
    controller: 'RpsPaymentController',
    handlers: ['confirm', 'split', 'cancel'],
    reason: 'universal',
  },
  /*
   * P80 · `SVC-1`. Asking for a quote or an appointment is something every
   * account may do: feature map §29 sells `raq` to *businesses*, so
   * `@Requires('raq')` would refuse every consumer at the plan step. The
   * capability in play is the business's, asked service-side of the business
   * (`can('raq')` on the owner's plan, at the act) behind the `services` flag;
   * the dashboard routes carry `@Requires('raq')` themselves.
   */
  {
    controller: 'ServicesController',
    handlers: ['suggest', 'requestAppointment'],
    reason: 'universal',
  },
  { controller: 'MeServiceProjectsController', handlers: 'all', reason: 'universal' },
  { controller: 'MeAppointmentsController', handlers: 'all', reason: 'universal' },
  /* The Colyseus server, not a person. See `service-token` above. */
  { controller: 'GameInternalController', handlers: 'all', reason: 'service-token' },
  /*
   * P81 · `RST-1`. Booking a table or joining a waitlist is something every
   * account may do: feature map §29 sells `reservations` and `kiosk` to
   * *businesses*, so `@Requires('reservations')` would refuse every guest at
   * the plan step. The capability in play is the restaurant's, asked
   * service-side of it (`can('reservations')` on the owner's plan, at the act)
   * behind the `restaurant` flag; the dashboard routes carry
   * `@Requires('reservations')` themselves. Cancelling is gated by nothing at
   * all — nobody may be kept in a booking by a plan.
   */
  { controller: 'RestaurantsController', handlers: ['hold', 'join'], reason: 'universal' },
  { controller: 'MeReservationsController', handlers: 'all', reason: 'universal' },
  { controller: 'MeWaitlistController', handlers: 'all', reason: 'universal' },
  /* The waitlist status link: a bearer token, verified in the handler. */
  { controller: 'WaitlistStatusController', handlers: 'all', reason: 'signed-callback' },
  /* A restaurant's kiosk, not a person. See `device` above. */
  { controller: 'KioskController', handlers: ['join', 'checkIn'], reason: 'device' },
  /*
   * P85d · `REV-3`. The guest experience survey's answer: the guest may have no
   * account, and what authorises the write is the texted single-use token
   * (256 bits, hashed at rest, expiring), checked inside the handler. §29's
   * matrix sells no tier of a survey at all, so neither door carries a feature
   * key — the capability is the `guest_survey` flag, asked in the service
   * because it gates none (P82b), and the venue's dashboard carries
   * `permission.reservation.manage` instead.
   */
  { controller: 'SurveyController', handlers: 'all', reason: 'signed-callback' },
  /*
   * P83a · `QA-1`. Feature map §29's entitlement matrix sells no Q&A tier:
   * asking, answering, voting, following and reporting are things every
   * account does, so a feature key here would be a row every plan grants (the
   * reviews and collections waivers). What §20 *does* ask for — enablement by
   * category and limits — are `qa.*` config rows the service enforces, and the
   * platform-wide switch is the `business_qa` flag, which gates no key and is
   * therefore asked with `FlagsService.isOn` inside the service (P82b).
   *
   * `askAi` is the exception, and a different one: its gate is the
   * `ai_prompts` row's own `feature_key`. See `ai-prompt` above.
   */
  { controller: 'QaController', handlers: ['ask'], reason: 'universal' },
  { controller: 'QaController', handlers: ['askAi'], reason: 'ai-prompt' },
  { controller: 'QaThreadController', handlers: 'all', reason: 'universal' },
  /*
   * P88b · `SOC-4`. The Talk forum: §29's matrix sells no forum tier, and
   * starting a thread, replying, editing, withdrawing and reporting are things
   * every account does. The switch is `talk_forum`, catalogued with `gates: []`
   * since P08 — so no `@Requires()` could ever ask it, and `ForumService` asks
   * it at the two acts that begin something (a thread, a reply) and nowhere
   * else, because the flag stops new posts only (P82b, P86a).
   */
  { controller: 'ForumController', handlers: 'all', reason: 'universal' },
  /*
   * TASK-104a · `SOC-3`. Calls: §29's matrix sells no calls tier, and the
   * switch is `calls`, catalogued with `gates: []` since P08 — its countries
   * targeting is §19's "geo flags". `CallService` asks it for the request's
   * own country at the two acts that connect somebody (start, accept); ending,
   * declining, reporting and measuring are never gated, so a switched-off
   * region still lets a person hang up and report (ADR-155).
   */
  { controller: 'CallsController', handlers: 'all', reason: 'universal' },
  /*
   * P98a · `RST-3`. The Order tap: anybody may tap Order on a listing, signed
   * in or not, and it records the surface it came from and nobody — a
   * measurement a page reports, whose only credential is the referral id it
   * mints. See `beacon` above. The provider's order callback is verified by
   * the adapter's own signature over the raw body inside the handler.
   */
  { controller: 'RestaurantMenusController', handlers: ['refer'], reason: 'beacon' },
  { controller: 'OrderingWebhookController', handlers: 'all', reason: 'signed-callback' },
  /*
   * P101d · `ADS-3`. The Conversion API: an organization's server, holding no
   * session, proves itself with an HMAC over the raw body by a key it holds
   * (`x-jeiger-conversion-key`); the tracking-number webhook is the
   * receptionist's, verified by the provider's signature. `enterprise.ads` is
   * asked where the key and the number are created (ADR-144).
   */
  { controller: 'ConversionsController', handlers: 'all', reason: 'signed-callback' },
  { controller: 'CallTrackingWebhookController', handlers: 'all', reason: 'signed-callback' },
  /* TASK-107c · `MON-4`. The SDK engines, called with a licence key. See `licence-key` above. */
  { controller: 'SdkEnginesController', handlers: 'all', reason: 'licence-key' },
];

/** Reasons that describe an unauthenticated caller. */
const PUBLIC_REASONS: ReadonlySet<WaiverReason> = new Set([
  'no-principal',
  'signed-callback',
  'service-token',
  'beacon',
  'device',
  'licence-key',
]);

/** `Controller.handler` keys a waiver applies to, resolved against the sweep. */
const waivedHandlers = (routes: readonly SweptRoute[]): Map<string, WaiverReason> => {
  const waived = new Map<string, WaiverReason>();

  for (const waiver of GATE_WAIVERS) {
    const handlers =
      waiver.handlers === 'all'
        ? routes
            .filter((route) => route.controller === waiver.controller)
            .filter((route) => !READ_METHODS.has(route.method))
            .map((route) => route.handler)
        : waiver.handlers;

    for (const handler of handlers) {
      waived.set(`${waiver.controller}.${handler}`, waiver.reason);
    }
  }

  return waived;
};

/** Every `*.controller.ts` under `src`, read once. */
const controllerSources = (): ReadonlyMap<string, string> => {
  const sources = new Map<string, string>();

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.controller.ts')) sources.set(path, readFileSync(path, 'utf8'));
    }
  };
  walk('src');

  return sources;
};

describe('every mutating endpoint is gated', () => {
  let app: INestApplication;
  let routes: SweptRoute[];
  let mutating: SweptRoute[];
  let waived: Map<string, WaiverReason>;

  beforeAll(async () => {
    app = await createApp();
    routes = sweepRoutes(app);
    mutating = routes.filter((route) => !READ_METHODS.has(route.method));
    waived = waivedHandlers(routes);
  });

  afterAll(async () => {
    await app.close();
  });

  it('found the router at all, so a green sweep means something', () => {
    // A sweep that matched nothing would satisfy every assertion below. These
    // bounds are a smoke test, not a budget: they were 422 and 243 when
    // written, and a prompt that adds a module raises them.
    expect(routes.length).toBeGreaterThanOrEqual(400);
    expect(mutating.length).toBeGreaterThanOrEqual(240);
    expect(mutating.filter((route) => route.requires !== undefined).length).toBeGreaterThanOrEqual(
      4,
    );
  });

  it('leaves no mutating route without a capability, a permission or a waiver', () => {
    const ungated = mutating
      .filter((route) => route.requires === undefined && route.permissions.length === 0)
      .filter((route) => !waived.has(`${route.controller}.${route.handler}`))
      .map((route) => label(route));

    expect(ungated).toEqual([]);
  });

  it('keeps no stale waiver — a route that gained a gate loses its entry', () => {
    const byKey = new Map(mutating.map((route) => [`${route.controller}.${route.handler}`, route]));

    const stale: string[] = [];
    for (const [key, reason] of waived) {
      const route = byKey.get(key);
      if (route === undefined) {
        stale.push(`${key}: no such mutating route (${reason})`);
        continue;
      }
      if (route.requires !== undefined) {
        stale.push(`${key}: now carries @Requires, so the waiver is obsolete`);
      } else if (route.permissions.length > 0) {
        stale.push(`${key}: now carries @RequiresPermission, so the waiver is obsolete`);
      }
    }

    expect(stale).toEqual([]);
  });

  it('names every waived controller in the sweep', () => {
    // A waiver for a controller that no longer ships would silently cover
    // nothing, and would keep covering nothing after somebody renamed it.
    const present = new Set(routes.map((route) => route.controller));
    const missing = [...new Set(GATE_WAIVERS.map((waiver) => waiver.controller))].filter(
      (controller) => !present.has(controller),
    );

    expect(missing).toEqual([]);
  });

  it('waives an unauthenticated route only for an unauthenticated reason', () => {
    const byKey = new Map(mutating.map((route) => [`${route.controller}.${route.handler}`, route]));

    const wrong: string[] = [];
    for (const [key, reason] of waived) {
      const route = byKey.get(key);
      if (route === undefined) continue; // reported by the stale-waiver test
      if (PUBLIC_REASONS.has(reason) !== route.isPublic) {
        wrong.push(
          `${label(route)}: waived as '${reason}' but the route is ${route.isPublic ? '@Public()' : 'authenticated'}`,
        );
      }
    }

    expect(wrong).toEqual([]);
  });

  it('documents the decision in every waived controller', () => {
    // The convention thirty-three file headers already kept. A waiver here and
    // nothing in the source would leave the next reader of that file with no
    // reason, which is the state this sweep exists to end.
    const sources = controllerSources();

    const undocumented: string[] = [];
    for (const controller of new Set(GATE_WAIVERS.map((waiver) => waiver.controller))) {
      const source = [...sources].find(([, text]) =>
        new RegExp(`class ${controller}\\b`).test(text),
      );

      if (source === undefined) {
        undocumented.push(`${controller}: no *.controller.ts declares it`);
      } else if (!source[1].includes('@Requires()')) {
        undocumented.push(`${controller}: ${source[0]} never explains the absent @Requires()`);
      }
    }

    expect(undocumented).toEqual([]);
  });

  it('waives a route as `wallet` only in a controller that spends through WALLET', () => {
    const sources = controllerSources();
    const wrong: string[] = [];
    for (const waiver of GATE_WAIVERS.filter((entry) => entry.reason === 'wallet')) {
      const source = [...sources].find(([, text]) =>
        new RegExp(`class ${waiver.controller}\\b`).test(text),
      );
      if (source === undefined || !source[1].includes('WALLET')) {
        wrong.push(`${waiver.controller}: waived as 'wallet' but never names WALLET`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('waives a route as `device` only in a controller guarded by KioskGuard', () => {
    // The assertion that makes the reason mean something: the device token is
    // the whole of the authentication, so a controller that lost the guard
    // while keeping `@Public()` fails here rather than quietly opening.
    const sources = controllerSources();
    const wrong: string[] = [];
    for (const waiver of GATE_WAIVERS.filter((entry) => entry.reason === 'device')) {
      const source = [...sources].find(([, text]) =>
        new RegExp(`class ${waiver.controller}\\b`).test(text),
      );
      if (source === undefined || !source[1].includes('UseGuards(KioskGuard)')) {
        wrong.push(`${waiver.controller}: waived as 'device' but never names KioskGuard`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('waives a route as `licence-key` only in a controller whose routes are SdkEngineRoutes', () => {
    // The `device` arrangement: the licence key is the whole of the
    // authentication, so a controller that lost `SdkKeyGuard` while keeping
    // `@Public()` fails here rather than quietly opening.
    const sources = controllerSources();
    const wrong: string[] = [];
    for (const waiver of GATE_WAIVERS.filter((entry) => entry.reason === 'licence-key')) {
      const source = [...sources].find(([, text]) =>
        new RegExp(`class ${waiver.controller}\\b`).test(text),
      );
      const posts = source === undefined ? 0 : (source[1].match(/^\s+@Post\(/gmu) ?? []).length;
      const guarded =
        source === undefined ? 0 : (source[1].match(/^\s+@SdkEngineRoute\(/gmu) ?? []).length;
      if (posts === 0 || posts !== guarded) {
        wrong.push(
          `${waiver.controller}: waived as 'licence-key' but not every route is an SdkEngineRoute`,
        );
      }
    }
    expect(wrong).toEqual([]);
  });

  it('waives a route as `ai-prompt` only in a controller that says it runs through AI_ENGINE', () => {
    // The `wallet` arrangement. The gate is the `ai_prompts` row's own
    // `feature_key`, which is invisible from the route — so what this checks is
    // that the controller *says* where its gate lives. A route that stopped
    // running a prompt and kept the waiver fails here rather than quietly
    // becoming ungated.
    const sources = controllerSources();
    const wrong: string[] = [];
    for (const waiver of GATE_WAIVERS.filter((entry) => entry.reason === 'ai-prompt')) {
      const source = [...sources].find(([, text]) =>
        new RegExp(`class ${waiver.controller}\\b`).test(text),
      );
      if (source === undefined || !source[1].includes('AI_ENGINE')) {
        wrong.push(`${waiver.controller}: waived as 'ai-prompt' but never names AI_ENGINE`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('gates nothing on an uncatalogued feature key', () => {
    // `@Requires` validates at decoration time and throws at boot, so this
    // cannot fail while the app starts. It is here because it is the assertion
    // the rule is *about*, and a future selector form that skipped the check
    // would be caught by it rather than by a 403 in staging.
    for (const route of routes) {
      for (const key of requiredKeys(route)) {
        expect(isFeatureKey(key), label(route)).toBe(true);
      }
    }
  });

  it('never asks a capability of a caller it has not identified', () => {
    // `@Requires` on a `@Public()` route would run the pipeline with no
    // principal: step 4 resolves the Free plan for everybody and step 6 charges
    // a quota to nobody. That is not a gate, it is a coin flip.
    const contradictory = routes
      .filter((route) => route.requires !== undefined && route.isPublic)
      .map((route) => label(route));

    expect(contradictory).toEqual([]);
  });
});
