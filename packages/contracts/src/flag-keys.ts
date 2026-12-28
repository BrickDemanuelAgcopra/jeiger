/**
 * The feature-flag catalogue (`FLAG-1`).
 *
 * The same arrangement as `CONFIG_KEYS`: this file is not the `feature_flags`
 * table, it is the *set of keys that table may hold*. A flag exists because
 * code reads it, so the key ships with that code and the Super Admin drives its
 * **state** — `disabled` → `rollout 10%` → `enabled` — without a deploy. An
 * uncatalogued key is refused by `/admin/flags`, which is what stops a typo
 * from creating a flag that looks configured and gates nothing.
 *
 * Every entry names its source. The twenty keys below are exactly the twenty
 * `docs/IMPLEMENTATION_PLAN.md` P08 lists; sixteen of them appear verbatim in
 * feature map §37 or PRD `FLAG-1`, and the remaining four name a capability the
 * feature map marks as flag-gated in its own section.
 *
 * **`gates` is derived, not stated.** PDD §6 step 1 calls
 * `flags.isOn(key, ctx)` with a *`FeatureKey`* (`event.create.date`) while
 * `FLAG-1` names flags in a different vocabulary (`date_events`), and nothing
 * in the design documents maps one to the other. `gates` is that mapping,
 * filled in only where the two names correspond unambiguously and left empty
 * otherwise — see PRD §12 question 12 and `docs/adr/ADR-015-feature-flags.md`.
 * A feature key that no flag gates is simply not flag-denied.
 */

import { z } from 'zod';
import type { FeatureKey } from './feature-keys.js';

export interface FlagKeyDefinition {
  /** The flag key as written in the design documents. */
  readonly key: string;
  readonly description: string;
  /** Where the key comes from — checked by review, not decoration. */
  readonly source: string;
  /**
   * The entitlement feature keys this flag gates in PDD §6 step 1. Empty where
   * the flag governs a capability that has no `FeatureKey` of its own (a home
   * feed variant, a moderation surface, an experiment cohort).
   */
  readonly gates: readonly FeatureKey[];
}

/** Identity, pinning the literal key so `FlagKey` is a closed union. */
function define<const TKey extends string>(
  definition: FlagKeyDefinition & { readonly key: TKey },
): FlagKeyDefinition & { readonly key: TKey } {
  return definition;
}

/*
 * ---------------------------------------------------------------------------
 * PDD §19 step 1 — the four flags Phase 1 ships with off
 * ---------------------------------------------------------------------------
 */

const phaseOneKeys = [
  define({
    key: 'date_events',
    description: 'Date Events: the product-driven two-person event type and its cost-share form.',
    source: 'PRD FLAG-1; PDD §19 step 1; feature map §37',
    gates: ['event.create.date'],
  }),
  define({
    key: 'rps_challenge',
    description: 'The Rock-Paper-Scissors challenge that decides who pays a Date Event.',
    source: 'PRD FLAG-1; PDD §19 step 1; feature map §37',
    gates: ['rps.challenge'],
  }),
  define({
    key: 'gift_this',
    description: 'Gift this: sending a product as a gift from a masonry card or a wishlist.',
    source: 'PRD FLAG-1; PDD §19 step 1; feature map §6, §37',
    gates: ['gift.send'],
  }),
  define({
    key: 'gift_payable_shops',
    description:
      'The masonry page names which of its businesses can be paid for a gift, so Gift this is ' +
      'drawn disabled ("This shop isn’t set up for gifts yet") for the rest. Off: the ' +
      'field is absent and Gift this behaves as before. Turned on once every client parses it.',
    source: 'PRD §12 q1302, q1304 (TASK-193); feature map §6',
    // A page-envelope field, not a capability: Gift this itself is `gift_this`.
    gates: [],
  }),
  define({
    key: 'masonry_home_v2',
    description:
      'The Pinterest-style product masonry home feed. PDD §19 rolls it out 10% → 100%, so this ' +
      'is the key the `rollout` state exists for.',
    source: 'PRD FLAG-1; PDD §19 step 1; feature map §6, §37',
    // The masonry feed is the home page, not a plan entitlement — feature map
    // §29 grants `masonry.featured.buy` (a business buying placement), which is
    // a different capability and is not gated by this flag.
    gates: [],
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Feature map §37 — the remaining named examples
 * ---------------------------------------------------------------------------
 */

const featureMapExampleKeys = [
  define({
    key: 'ai_assistant',
    description: 'The business/organizer AI assistant in the dashboard.',
    source: 'Feature map §37 (named example); §33',
    gates: ['ai.assistant'],
  }),
  define({
    key: 'menu_vision',
    description: 'Menu Vision: importing a restaurant menu from a photograph.',
    source: 'Feature map §37 (named example); §22',
    gates: ['menu_vision'],
  }),
  define({
    key: 'friends_enabled',
    description:
      'Friends: requests, lists, friends’ event activity and nearby discovery. Feature map §19 ' +
      'lists “disable” as an administrator control for exactly this.',
    source: 'Feature map §37 (named example); §19',
    gates: [],
  }),
  define({
    key: 'qr_checkin',
    description: 'QR tickets and the organizer check-in scanner.',
    source: 'Feature map §37 (named example); §14',
    // `event.ticketing` is the *paid* ticketing entitlement; QR check-in also
    // covers free RSVPs, so the two are not the same capability.
    //
    // P86a builds it, and the empty `gates` list is why `AttendanceService`
    // asks `FlagsService.isOn` itself: a route carrying no `@Requires()` is a
    // route the entitlement guard never runs, so a flag that gates no feature
    // key has nobody to ask it (the P82b rule, the `AdServerService`
    // precedent). Its other consumer is `business-actions.ts`'s `check_in`
    // row, which is a *business listing* check-in and not this one.
    gates: [],
  }),
  /*
   * P86a · `RSVP-2`. Feature map §14 row 2's Super Admin column is literally
   * "Waitlist toggle", and CLAUDE.md requires a new capability to ship behind a
   * flag defaulting off.
   *
   * `gates` is empty for the reason `qr_checkin`'s is, and deliberately does
   * **not** list `waitlist.priority`: that key is the *weighting inside* the
   * queue, so gating it here would leave the queue running unweighted rather
   * than switched off, which is not what "off" means. `EventWaitlistService`
   * asks the flag directly, and there is no second `config` row saying the same
   * thing — one switch, not two.
   */
  define({
    key: 'event_waitlist',
    description:
      'The event waitlist: queueing on a full event, auto-promotion, the claim window and the ' +
      'organizer’s reorder.',
    source: 'Feature map §14 row 2 ("Waitlist toggle"); PRD RSVP-2; CLAUDE.md (Kubernetes)',
    gates: [],
  }),
  define({
    key: 'hybrid_events',
    description: 'Hybrid events: an in-person event with an online joining option.',
    source: 'Feature map §37 (named example); §11',
    gates: ['event.hybrid'],
  }),
  /*
   * P43 · `EVT-1`: "each type individually flaggable". Four of the kinds P43
   * adds; the fifth, fundraising, reuses P08's `fundraising` flag below. Seeded
   * off, as every new capability is (CLAUDE.md, Kubernetes). `EVENT_TYPE_RULES`
   * in `event.ts` names the same pairing, and a test holds the two in step.
   */
  define({
    key: 'network_events',
    description: 'Network events: one event run across several groups of a Pro Network.',
    source: 'PRD EVT-1; feature map §11 ("network/multi-group"), §27',
    gates: ['event.create.network'],
  }),
  /*
   * P100d · `NET-1`: the registration form builder. Off, a form is held to
   * what P48's four question types could say — the gate on everything new
   * (types, conditions, sensitive declarations) without taking away a form an
   * organizer already has. `registration.forms` stays the plan's half.
   */
  define({
    key: 'registration_form_builder',
    description:
      'The registration form builder: every §27 question type, conditional questions, consent and sensitive-field declarations.',
    source:
      'PRD NET-1; feature map §27 row 3; CLAUDE.md (Kubernetes: new capabilities behind flags)',
    gates: [],
  }),
  define({
    key: 'event_templates',
    description: 'Events created from a template.',
    source: 'PRD EVT-1; feature map §11 ("template-based"), §14 ("Event templates (Pro)")',
    gates: ['event.create.template'],
  }),
  define({
    key: 'community_events',
    description: 'Official community events run by the platform’s community team.',
    source: 'PRD EVT-1; feature map §11 ("community (official)")',
    gates: ['event.create.community'],
  }),
  define({
    key: 'elite_events',
    description: 'Elite-only events, open to a recognised audience alone.',
    source: 'PRD EVT-1; feature map §11 ("Elite-only"), §16',
    gates: ['event.create.elite_only'],
  }),
  define({
    key: 'event_reviews',
    description: 'Reviews on events, as distinct from reviews on businesses and products.',
    source: 'Feature map §37 (named example); §16',
    gates: [],
  }),
  define({
    key: 'member_dues',
    description: 'Membership dues: recurring group membership payments and their renewals.',
    source: 'Feature map §37 (named example); §14',
    gates: ['group.dues'],
  }),
  define({
    key: 'opening_moves',
    description:
      'Opening Moves on the dating profile. Mandatory in some regions (PRD §8, feature map §2), ' +
      'which is expressed as targeting on this flag rather than as a branch in code.',
    source: 'Feature map §37 (named example); §2',
    gates: [],
  }),
  /*
   * P84c gave this flag its reader, and two things about it are worth writing
   * down where the next AI flag is added.
   *
   * It is the **only** AI flag with a real `gates` list, so it is asked at
   * `can()` step 1 by `@Requires('photo.insights')` and there is no
   * `FlagsService.isOn()` anywhere — the opposite of `ai_event_planner`,
   * `ai_business_digest` and the rest, which gate nothing and are read in a
   * service (P82b). The difference is not a style choice: §29's matrix sells
   * "photo insights" and sells no tier of the others, so this one has a key to
   * gate and they would only have had a key that refused everybody at `plan`.
   *
   * It is also where `PROF-4`'s **cohorts** come from, and they needed no code:
   * `beta` plus `targeting.cohort` is the flag system's own invite-list
   * (ADR-015, `bee_pilot`), so "cohorts/experiments" in feature map §2 and §33
   * is a flag state an administrator sets rather than a thing to build.
   */
  define({
    key: 'ai_photo_feedback',
    description:
      'AI photo feedback, Best Photo and AI profile guidance — feature map §2 gives all three ' +
      'one row and §29 one cell, so they are one flag. Off: both routes answer ' +
      '`available: false`. Feature map §37 writes this key as `ai_photo_feedback.US`; the ' +
      'region is `targeting.countries`, not part of the key — a key per country cannot express ' +
      'a rollout and multiplies with every new market. `beta` plus `targeting.cohort` is how ' +
      'it is offered to a pilot group.',
    source: 'Feature map §37 (named example, `ai_photo_feedback.US`); §2, §33; PRD PROF-4',
    gates: ['photo.insights'],
  }),
  define({
    key: 'travel_mode',
    description: 'Travel Mode: browsing and matching in a city the user is not currently in.',
    source: 'Feature map §37 (named example); §4, §15',
    gates: ['geo.travel_mode'],
  }),
] as const;

/*
 * ---------------------------------------------------------------------------
 * Capabilities the feature map marks flag-gated in their own sections
 * ---------------------------------------------------------------------------
 */

const sectionGatedKeys = [
  /*
   * P68. Feature map §15 gives Liked You and Discover a "feature flag" in the
   * Super Admin column. Neither surface has a feature key of its own — Liked
   * You is open to every account and only its *full* view is a grant
   * (`dating.liked_you.full`), Discover sells no tier — so both gate nothing
   * in the pipeline and are asked with `isOn()` by the route. Seeded off.
   */
  define({
    key: 'liked_you',
    description:
      'Liked You: the grid of people who liked you — blurred without `dating.liked_you.full`, ' +
      'full with it. Feature map §15 lists a feature flag as its administrator control.',
    source: 'Feature map §15 (Liked You row); PRD DATE-5',
    gates: [],
  }),
  define({
    key: 'discover',
    description:
      'The Discover tab: the daily Recommended for You set. Feature map §15 lists a feature flag ' +
      'as its administrator control.',
    source: 'Feature map §15 (Discover row); PRD DATE-3',
    gates: [],
  }),
  define({
    key: 'suggest_a_date',
    description:
      'Suggest a Date, which routes a match into the Date Event form. Feature map §15 marks it ' +
      '“experimental” with a “geo experiment, eligibility, rollback” admin control.',
    source: 'Feature map §15, §37 (A/B tests & cohorts row); PRD DATE-6',
    gates: [],
  }),
  /*
   * P69. Feature map §15 gives Share Date "feature manager, link security, geo
   * flag". It has no feature key — §29 sells no tier of a safety feature — so,
   * like `liked_you`, it gates nothing in the pipeline and the route asks
   * `isOn()`; "geo" is this flag's `countries` targeting. Seeded off.
   */
  define({
    key: 'share_date',
    description:
      'Share Date: a revocable, expiring link to a confirmed Date Event’s time, place and match, ' +
      'for trusted contacts. Feature map §15 lists a feature manager and a geo flag.',
    source: 'Feature map §15 (Share Date row); PRD DATE-6',
    gates: [],
  }),
  /*
   * P70 · `VER-1`. Verification is a safety feature §29 sells no tier of, so
   * like `share_date` these gate nothing in the pipeline and the route asks
   * `isOn()`. Feature map §30's "geo rules" and "country availability" are
   * each flag's `countries` targeting. All three are seeded off.
   */
  define({
    key: 'photo_verification',
    description:
      'Selfie verification: a selfie compared with the profile’s photos, reviewed by a person, ' +
      'earning the photo_verified badge. Feature map §30 lists geo rules for it.',
    source: 'Feature map §30 (Photo/selfie verification row); PRD VER-1',
    gates: [],
  }),
  define({
    key: 'id_verification',
    description:
      'Government ID verification through the provider, earning the id_verified badge. ' +
      'Feature map §30 gives it “country availability”, which is this flag’s targeting.',
    source: 'Feature map §30 (Government ID row: "country availability"); PRD VER-1',
    gates: [],
  }),
  define({
    key: 'photo_verification_required',
    description:
      'Makes a photo verification mandatory for Date Mode where it is on. PRD §12.1 #5: ' +
      '“a per-region flag, default off; a region is opted in explicitly” — the region is ' +
      'this flag’s countries targeting.',
    source: 'Feature map §30 ("mandatory by region"); PRD VER-1, §12.1 #5',
    gates: [],
  }),
  /*
   * P71 · `SOC-2`, `DATE-7`. None of these has a feature key — §29 sells no
   * tier of a chat extra, of a safety review or of Snooze (Incognito is the
   * `dating.incognito` grant, gated by `can()`) — so, like `share_date`, they
   * gate nothing in the pipeline and each route or send path asks `isOn()`.
   * All five are seeded off (CLAUDE.md: new capabilities ship behind flags
   * defaulting off).
   */
  define({
    key: 'chat_gifs',
    description:
      'GIFs in chat: provider search and GIF messages. Feature map §19 lists a GIF provider as ' +
      'the administrator control; the provider is `messaging.gif_provider`.',
    source: 'Feature map §19 (Chat extras row); PRD SOC-2',
    gates: [],
  }),
  define({
    key: 'voice_notes',
    description:
      'Voice notes in chat: an audio upload through the media pipeline, sent as a voice message.',
    source: 'Feature map §19 (Chat extras row: "voice notes", "voice config"); PRD SOC-2',
    gates: [],
  }),
  define({
    key: 'question_game',
    description:
      'The Question Game in chat: a question from the `question_game` catalogue or the sender’s own.',
    source:
      'Feature map §19 (Chat extras row: "Question Game (catalog + custom)", "Question CMS"); PRD SOC-2',
    gates: [],
  }),
  define({
    key: 'review_before_send',
    description:
      'Review Before You Send: a harm score from the safety model decides warn, require edit or ' +
      'block before a chat message or a Note is written. Thresholds are `messaging.review_rules`.',
    source:
      'Feature map §19 (Review Before You Send row), §15 (Notes: "Review-Before-Send"); PRD SOC-2',
    gates: [],
  }),
  define({
    key: 'media_ai_moderation',
    description:
      'The media detectors: the Private Detector, weapon, QR-code and celebrity recognition and ' +
      'dish labelling, run as one vision call over every uploaded image. Thresholds are ' +
      '`moderation.thresholds` and `moderation.blur_thresholds`; the deterministic rules run ' +
      'whether this is on or off.',
    /*
     * P85a · `MED-1`. `gates: []`, so no route carries it and the **pipeline**
     * asks it with `isOn()` — P82b's rule: a flag with an empty gate list has
     * nobody to ask it, and an upload is not a gated capability anybody buys.
     *
     * It is a third switch over a capability two config rows already disable,
     * and it earns its place: an operator stopping JEIGER from sending
     * everybody's photographs to a vendor should not have to work out that
     * emptying two threshold maps is how you do it.
     */
    source: 'Feature map §17 row 4, §31 row 4, §33; PRD MED-1, TS-3',
    gates: [],
  }),
  define({
    key: 'trust_detectors',
    description:
      'The five text detectors: spam, scam/financial solicitation, hate/harassment, fake ' +
      'profiles and fake reviews, run as one model call over what somebody typed. Thresholds ' +
      'are `trust.detector_thresholds` and `trust.detector_flag_thresholds`; the deterministic ' +
      'policy scan runs whether this is on or off, and the Deception Detector needs no model.',
    /*
     * P85b · `TS-3`. `gates: []`, so the **scan** asks it with `isOn()` —
     * P82b's rule, and `media_ai_moderation`'s precedent: a flag with an empty
     * gate list has nobody to ask it, and submitting a review is not a gated
     * capability anybody buys.
     *
     * Asked with a context that has a country and no account, so a `countries`
     * targeting works and a `rollout` percentage never matches. That is the
     * honest shape for a switch over whether a vendor sees what people wrote:
     * a per-account rollout of a detector would mean the same sentence is
     * judged for some people and not others.
     */
    source: 'Feature map §31 row 4, §33; PRD TS-3',
    gates: [],
  }),
  define({
    key: 'snooze_mode',
    description:
      'Snooze Mode: hide from candidates, pause match timers, keep chats, show matches an Away ' +
      'status — for one of `snooze.durations`.',
    source: 'Feature map §15 (Snooze Mode row); PRD DATE-7',
    gates: [],
  }),
  define({
    key: 'bee_pilot',
    description:
      'The Bee AI dating assistant pilot — invite-only, so it is the key the `beta` state and ' +
      'its cohort list exist for. The experiment itself arrives with P105.',
    source: 'Feature map §37 (A/B tests & cohorts row); §15, §33; PRD DATE-7',
    gates: [],
  }),
  define({
    key: 'calls',
    description:
      'Voice and video calls between matches. Feature map §19 lists “geo flags” as the ' +
      'administrator control, so availability is targeting on this flag.',
    source: 'Feature map §19; PRD SOC-3',
    gates: [],
  }),
  define({
    key: 'virtual_goods',
    description:
      'The RPS virtual-goods catalogue and coin economy. PDD §19 step 3 requires legal sign-off ' +
      'before coins go live, which is what keeping this off until then means.',
    source: 'PDD §9.4, §19 step 3; PRD RPS-8',
    // P102a: the economy's one key. Earning asks the flag in the service.
    gates: ['rps.cosmetics'],
  }),
  define({
    key: 'talk_forum',
    description: 'The Talk forum: categories and cities, threads, replies and reporting.',
    source: 'Feature map §19; PRD SOC-4',
    gates: [],
  }),
  define({
    key: 'fundraising',
    description:
      'Fundraising campaigns on events. Feature map §14 gives the administrator control for this ' +
      'row as, literally, “feature flag, provider integration”.',
    source: 'Feature map §14; PRD RSVP-5; PRD EVT-1 (P43)',
    // P43 gives it its first gate. A fundraising *event* is the campaign's
    // host, and a second `fundraising_events` flag beside this one would be two
    // switches an operator must remember to flip together.
    gates: ['event.create.fundraising'],
  }),
  define({
    key: 'ads',
    description:
      'Advertising (P79): businesses creating campaigns and buying promotions, and sponsored ' +
      'units being served into search, the home masonry and the page placements. Off: nothing ' +
      'is sold and nothing is served.',
    source:
      'PRD ADS-1, ADS-2; feature map §26; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    // Serving asks the flag directly (it has no feature key of its own — a
    // viewer does not *hold* the right to see an advertisement); selling is
    // `ads.campaigns`, which this flag gates at `can()` step 1.
    gates: ['ads.campaigns'],
  }),
  define({
    key: 'event_boost',
    description:
      'An organizer buying a boost of their own event (P87a). On top of `ads`: both must be on, ' +
      'because a boost is advertising. Off: an organizer cannot buy one; a boost already running ' +
      'keeps serving and can still be cancelled.',
    source: 'PRD EVT-10; feature map §11 ("Event promotion / Boost"), §26, §39',
    // Empty on purpose, so the service asks it (the P82b rule). §29's
    // entitlement matrix sells no tier of "may boost an event", and a feature
    // key no plan grants refuses *everybody* at `can()`'s `plan` step (q543).
    // `ads.campaigns` cannot stand in: it is `audience: ['business']` and an
    // organizer is a person.
    gates: [],
  }),
  define({
    key: 'services',
    description:
      'Request a Quote (P80): consumers sending projects, businesses receiving leads, quoting and ' +
      'finding Nearby Jobs, and appointments. Off: no project can be sent and no business can ' +
      'take a lead.',
    source:
      'PRD SVC-1; feature map §21; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    // The consumer's side asks the flag directly (a consumer does not *hold*
    // Request a Quote — every account may ask); the business's side is `raq`,
    // which this flag gates at `can()` step 1.
    gates: ['raq'],
  }),
  define({
    key: 'restaurant',
    description:
      'The Restaurant Suite (P81): reservations, the remote waitlist and kiosk check-in. Off: no ' +
      'table can be held or booked, nobody can join a waitlist, and no kiosk answers.',
    source:
      'PRD RST-1; feature map §22; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    // The guest's side asks the flag directly (a guest does not *hold*
    // reservations — every account may book); the business's side is
    // `reservations` and `kiosk`, which this flag gates at `can()` step 1.
    gates: ['reservations', 'kiosk', 'guest_manager'],
  }),
  define({
    key: 'ai_receptionist',
    description:
      'The AI Receptionist / Host (P99): a business’s dedicated number answered by the AI. Off: ' +
      'no number can be provisioned or configured, and a call to a number already given hears ' +
      '"not taking calls" and is hung up — nothing reaches a model.',
    source:
      'PRD AIP-1; feature map §23; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    // The business's side of the add-on: `can('receptionist')`, asked of the
    // owner at every setting write and at every call (ADR-133).
    gates: ['receptionist'],
  }),
  define({
    key: 'guest_survey',
    description:
      'The guest experience survey (P85d): a visitor is texted a link after a completed visit, ' +
      'and the venue reads the answers. Off: no survey is created or sent and the dashboard is ' +
      'empty. A link already sent keeps working — turning this off stops new sends, it does not ' +
      'strand a guest holding one.',
    source:
      'PRD REV-3; feature map §16 row 8; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    /*
     * **No gated keys, so nobody asks it at `can()`.** §29's matrix sells no
     * tier of a survey — the capability the guest exercises is answering, which
     * every account (and every guest with no account) holds, and the venue's
     * side is a read. Naming a feature key here would refuse *every* business at
     * `can()`'s `plan` step rather than gate anything (P83a's rule, q543's
     * shape). So the flag is asked in the service, the `AdServerService`
     * precedent P82b wrote down.
     */
    gates: [],
  }),
  define({
    key: 'product_comments',
    description:
      'Comments under a product on its page (TASK-132): anybody signed in may add one, reply, ' +
      'like and report; the author withdraws their own and the business removes one from its ' +
      'own product. Off: no comment is accepted and the section is not drawn. Comments already ' +
      'written are kept and come back when it is turned on again.',
    source:
      'PRD HOME-9; feature map §6 ("Product page: comments"); ' +
      'CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    /*
     * No gated keys, the `guest_survey` posture: §29 sells no tier of
     * commenting, so naming a feature key would refuse every account at
     * `can()`'s `plan` step. The service asks the flag.
     */
    gates: [],
  }),
  /*
   * TASK-170 · `EVT-11`, `EVT-13` (owner, 2026-10-24; PRD §12 q1266, q1267).
   * No gated keys, `product_comments`' posture: §29 sells no tier of either, so
   * each read asks its flag in the service (the picker) or on the page (the
   * preview).
   */
  define({
    key: 'event_invitee_picker',
    description:
      'The participants form offers JEIGER people — accepted friends, past guests of your events ' +
      'and members of your groups — and invites them by account, so they answer in the app ' +
      '(TASK-170). Off: the suggestions read answers nothing and the form keeps typed entry only.',
    source:
      'PRD EVT-11, EVT-6; PRD §12 q1266; ' +
      'CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'event_link_previews',
    description:
      'A shared `/events/:id` link unfurls with an Open Graph / Twitter card and a 1200×630 image ' +
      'drawn from the public cover (TASK-170). Off: the page declares no preview.',
    source:
      'PRD EVT-13; PRD §12 q1267; ' +
      'CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  /*
   * TASK-198b · `PLAN-2`, ADR-176. A platform switch, not a feature: on, a
   * business-audience key on a business or organization route resolves steps 4
   * and 6 against the subject's owner instead of the caller. Gates no feature
   * key; the resolver asks it. Turned on per environment by the operator.
   */
  define({
    key: 'business_plan_holder',
    description:
      'Business capabilities resolve from the business acted on: on a business or organization ' +
      'route, a business-audience key reads the owner’s plans (the business default plan and what ' +
      'the owner bought), not the caller’s. Off: every key reads the caller’s plans, as before.',
    source:
      'ADR-176; PRD §12 q543, q868, q1306; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  /*
   * TASK-217 · `PLAN-2`, ADR-177. `business_plan_holder`'s organizer twin, a
   * flag of its own so the two roll out and back independently: on, an
   * organizer-audience key on a group or network route reads the Primary
   * Organizer's or the founder's plans. Gates no feature key.
   */
  define({
    key: 'organizer_plan_holder',
    description:
      'Group and network capabilities resolve from the organizer who holds the plan: on a ' +
      'group or network route, an organizer-audience key reads the Primary Organizer’s or the ' +
      'network founder’s plans, not the caller’s. Off: every key reads the caller’s plans, as before.',
    source:
      'ADR-177; PRD §12 q868, q917; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'consumables',
    description:
      'Buying consumables packs (SuperSwipes, Spotlights, Notes) for the wallet with a card ' +
      '(TASK-210). Off: `POST /me/wallet/purchases` refuses; balances, allowances and spending ' +
      'are unaffected. Off in production until the legal pages describe it (PRD §12 q1336, q1337).',
    source:
      'PRD PAY-2; PRD §12 q1336, q1337; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: ['wallet.purchase'],
  }),
  define({
    key: 'meetup_organizer_payee',
    description:
      'A Meetup Event with no venue collects the shares of its guests for the organizer (TASK-222): ' +
      'Send asks for a payouts-enabled account, every guest but the organizer is charged at ' +
      '`event.charge_at`, and the organizer is paid out less the `commission_costshare` fee. ' +
      'Off: a venueless Meetup settles nothing (`no_venue`), as before.',
    source: 'PRD CS-8, PAY-3; PRD §12 q1341 (owner, 2026-10-31: option B), q1342',
    gates: [],
  }),
  define({
    key: 'venue_types',
    description:
      'Venue types (TASK-240): a venue states which types it offers (volleyball court, function ' +
      'room…) with their facility details, the Create Event venue search filters on them, and an ' +
      'organizer answers the chosen type’s event details. Off: both writes are refused and the ' +
      'forms hide the sections; what was saved is kept and still read.',
    source:
      'PRD EVT-21, BIZ-8, TAX-5; PRD §12 q1347; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_manual_payment',
    description:
      'Pay the venue by QR (TASK-282): in a country of venue.manual_payment_countries, a venue with an ' +
      'active payment profile is paid by scanning its QR Ph code; the organizer sends the reference, the ' +
      'amount and a receipt photo and the venue confirms. Off: court payments are by card, as before.',
    source:
      'PRD EVT-26; PRD §12 q1494–q1496; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_availability_calendar',
    description:
      'Availability calendar (TASK-280/281): a venue offer’s days and start times, free or taken, ' +
      'shown before an organizer picks a time (`GET /businesses/:id/venue-availability`, the Game ' +
      'form’s When section). Off: the read is a 404 and the form keeps its date and time boxes.',
    source:
      'PRD EVT-25; PRD §12 q1493; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_promo_codes',
    description:
      'Venue promo codes (TASK-287): a venue makes codes worth a percentage or an amount off its courts; ' +
      'an organizer types one when holding courts and the discount is copied onto the booking. Off: no ' +
      'code box is drawn, a typed code is refused and the venue’s list is read-only.',
    source:
      'PRD BIZ-11; PRD §12 q1498; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_units',
    description:
      'Courts and per-court calendars (TASK-241a): a venue’s offer of N units becomes N named units, an ' +
      'accepted booking is given the units it asked for (or the venue’s pick) and the bookings calendar ' +
      'shows a row per unit. Off: units are neither created nor assigned; bookings work as before.',
    source:
      'PRD RST-5, EVT-22, BIZ-9, BIZ-10, REV-4; PRD §12 q1348; ADR-180; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_shared_space',
    description:
      'Shared spaces (TASK-241b): a venue lays its units out over spaces made of cells (one gym as a ' +
      'full court, two half courts or four pickleball courts), and a booking on one unit blocks every ' +
      'unit sharing a cell. Off: the layout write is refused; units stay one per space.',
    source:
      'PRD RST-5, EVT-22, BIZ-9, BIZ-10, REV-4; PRD §12 q1348; ADR-180; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_instant_book',
    description:
      'Instant booking (TASK-241c): a verified venue may let organizers hold its free courts for ' +
      'venue.hold_minutes and confirm them at Send with no decision. Off: offers cannot turn it on ' +
      'and holds are refused; every booking is a request, as before.',
    source:
      'PRD RST-5, EVT-22, BIZ-9, BIZ-10, REV-4; PRD §12 q1348; ADR-180; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_facility_payment',
    description:
      'Facility payment (TASK-241d): an offer priced per unit-hour makes the organizer prepay the ' +
      'court before players are invited; the settlement then repays the organizer. Off: prices are ' +
      'not collected and the settlement pays the venue as before.',
    source:
      'PRD RST-5, EVT-22, BIZ-9, BIZ-10, REV-4; PRD §12 q1348; ADR-180; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_tiers',
    description:
      'Verification tiers (TASK-241e): venue search shows listed / claimed / verified / licensed, ' +
      'and an unclaimed listing reads as a place that takes no booking request. Off: tiers are ' +
      'not shown and every eligible venue is asked as before.',
    source:
      'PRD RST-5, EVT-22, BIZ-9, BIZ-10, REV-4; PRD §12 q1348; ADR-180; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_location_only',
    description:
      'Location-only listings (TASK-241f): a venue may mark itself a place an event is held at, ' +
      'never a bookable venue; picking it fills the address and sends no request, hold or payment. ' +
      'Off: the mark is refused and ignored.',
    source:
      'PRD RST-5, EVT-22, BIZ-9, BIZ-10, REV-4; PRD §12 q1348; ADR-180; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_tee_sheets',
    description:
      'Golf tee sheets (TASK-243c): a golf course states its tee times, places per tee time and ' +
      'price per player, and an organizer holds places at one tee time instantly. Off: a golf ' +
      'course takes booking requests only and the tee-sheet screen is refused.',
    source:
      'PRD RST-7; PRD §12 q1350; ADR-181 §3; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_quotes',
    description:
      'Outings and parties (TASK-243e): a venue answers a booking request with a quote (lines, ' +
      'expiry, deposit, balance and headcount dates, cancellation schedule); the organizer ' +
      'accepting it accepts the booking and owes the deposit. Off: requests are accepted or ' +
      'declined as before, and the quote routes are refused.',
    source:
      'PRD RST-4, RST-6, RST-7; PRD §12 q1350; ADR-181 §4; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_leagues',
    description:
      'League billing (TASK-243m): an organizer turns a weekly, counted event series at an ' +
      'instant-booking venue into a league — every week is booked and its facility payment is ' +
      'charged on the organizer’s saved card before it starts, a set number of times. A ' +
      'failed charge leaves that week unpaid; cancelling stops later charges. Off: the league ' +
      'routes are refused and the sweep books and charges nothing.',
    source:
      'PRD RST-6, RST-7; PRD §12 q1351; ADR-181 §5; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_dynamic_pricing',
    description:
      'Dynamic venue pricing (TASK-243p): a venue prices an offer by day and time (peak and ' +
      'off-peak rates in its own zone) and, opted in per offer, by demand (a multiplier from how ' +
      'many of its units are already held for the slot, clamped by config). One contracts rule ' +
      'prices the hold, the accepted request, the facility payment and the quote, and the price ' +
      'is copied onto the booking when held. Off: the pricing routes are refused and every ' +
      'booking is priced at the single unit price, as before.',
    source:
      'PRD RST-6, RST-7, MON-3; PRD §12 q1465–q1469; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_session_extensions',
    description:
      'Session extensions (TASK-243o): the organizer or the venue extends an accepted lane or ' +
      'court booking by a number of minutes when the same units are free for the extra time, ' +
      'turnaround included — the cell-hold exclusion constraint judges, and no other booking ' +
      'moves. A priced court owes the extra time. Off: the extend routes are refused.',
    source:
      'PRD RST-6; PRD §12 q1430, q1431; ADR-181 §5; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_waitlist',
    description:
      'Lane waitlist (TASK-243n): when no lanes are free for an event’s slot its organizer may ' +
      'wait for it; a lane that frees is held for the head of the line for ' +
      'venue.waitlist_claim_minutes, and an unclaimed offer passes to the next. Off: nobody ' +
      'joins and no offer is made.',
    source:
      'PRD RST-6; PRD §12 q1460, q1461; ADR-181 §5; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'tournaments',
    description:
      'Tournaments for premium organizers (TASK-244b): an organizer drafts and publishes a ' +
      'tournament of divisions, players register free (a doubles partner accepts an ' +
      'invitation; a full division takes a waitlist) and the draw locks into stages and ' +
      'matches. Off: every tournament capability is refused at `flag`, registration and ' +
      'the public pages answer 404; cancelling stays possible.',
    source:
      'PRD TRN-1; PRD §12 q1355, q1361; PDD §8.14; ADR-182; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [
      'tournament.create',
      'tournament.paid_entry',
      'tournament.max_entrants',
      'tournament.divisions_max',
      'tournaments.per_month',
    ],
  }),
  define({
    key: 'tournaments_pickleball',
    description:
      'Pickleball tournaments (TASK-244b), the first sport (q1361): asked beside ' +
      '`tournaments` when a pickleball tournament is created, published or registered for. ' +
      'Off: no pickleball tournament is created, published or entered.',
    source:
      'PRD TRN-1, TRN-2; PRD §12 q1361; PDD §8.14 ("later `tournaments_<sport>`"); ADR-182 §5',
    gates: [],
  }),
  define({
    key: 'tournaments_tennis',
    description:
      'Tennis tournaments (TASK-245, R2): sets of games with set tiebreaks, ad or no-ad, short ' +
      'sets and an optional match tiebreak in lieu of the deciding set, validated against the ' +
      'frozen ruleset. Asked beside `tournaments` when a tennis tournament is created, ' +
      'published or registered for. Off: no tennis tournament is created, published or entered.',
    source: 'PRD TRN-10; PRD §12 q1361, q1372; PDD §8.14; ADR-182 §5',
    gates: [],
  }),
  define({
    key: 'tournaments_table_tennis',
    description:
      'Table tennis tournaments (TASK-245, R2): games to 11 won by two, best of 3, 5 or 7, and ' +
      'ITTF group ranking (2/1/0 match points, ties broken among the tied players only). Asked ' +
      'beside `tournaments` when a table tennis tournament is created, published or registered ' +
      'for. Off: no table tennis tournament is created, published or entered.',
    source: 'PRD TRN-10; PRD §12 q1361, q1373; PDD §8.14; ADR-182 §5',
    gates: [],
  }),
  define({
    key: 'tournaments_volleyball',
    description:
      'Volleyball tournaments (TASK-246, R3): rostered teams, rally sets validated against the ' +
      'frozen ruleset (FIVB / USAV presets), pools ranked on match points by set score, set ' +
      'ratio and point ratio, work teams and the constraint scheduler. Asked beside `tournaments` ' +
      'when a volleyball tournament is created, published or registered for. Off: no volleyball ' +
      'tournament is created, published or entered.',
    source: 'PRD TRN-4, TRN-6, TRN-10; PRD §12 q1361, q1381, q1383–q1385; PDD §8.14; ADR-182 §5',
    gates: [],
  }),
  define({
    key: 'tournaments_basketball',
    description:
      'Basketball tournaments (TASK-246, R3): rostered teams, five-a-side and FIBA 3x3 played ' +
      'separately, one final score per game, FIBA group ranking and an optional capped point ' +
      'differential. Asked beside `tournaments` when a basketball tournament is created, ' +
      'published or registered for. Off: no basketball tournament is created, published or entered.',
    source: 'PRD TRN-4, TRN-6, TRN-10; PRD §12 q1361, q1382–q1385; PDD §8.14; ADR-182 §5',
    gates: [],
  }),
  define({
    key: 'tournaments_golf',
    description:
      'Golf tournaments (TASK-247, R4): hole-by-hole rounds feeding gross, net (WHS Appendix C ' +
      'allowances applied to an entered Handicap Index — JEIGER never issues one) and Stableford ' +
      'leaderboards and a team scramble, with a tee-time or shotgun start list. Asked beside ' +
      '`tournaments` when a golf tournament is created, published or registered for. Off: no golf ' +
      'tournament is created, published or entered.',
    source: 'PRD TRN-3, TRN-10; PRD §12 q1356, q1361, q1387–q1391; PDD §8.14; ADR-182 §5',
    gates: [],
  }),
  define({
    key: 'tournaments_bowling',
    description:
      'Bowling tournaments (TASK-247, R4): game totals entered by hand (0–300), scratch or ' +
      'handicap from an entered average (basis, percentage and cap as ruleset numbers), squads ' +
      'and lane pairs, Baker teams and a stepladder final. Asked beside `tournaments` when a ' +
      'bowling tournament is created, published or registered for. Off: no bowling tournament is ' +
      'created, published or entered.',
    source: 'PRD TRN-3, TRN-10; PRD §12 q1361, q1392–q1395; PDD §8.14; ADR-182 §5',
    gates: [],
  }),
  define({
    key: 'tournaments_swiss',
    description:
      'Swiss divisions (TASK-248, R5): a set number of rounds paired by score a round at a time ' +
      'by the organizer, never a rematch while another pairing exists, with Buchholz, ' +
      'Median-Buchholz and Sonneborn-Berger tie-breaks. Asked when a Swiss division is made and ' +
      'when a round is paired. Off: no Swiss division is created or paired.',
    source: 'PRD TRN-3; PRD §12 q1396–q1398; PDD §8.14',
    gates: [],
  }),
  define({
    key: 'tournaments_rotating',
    description:
      'Rotating-partner divisions (TASK-248a, R5): individuals register, the organizer ' +
      'generates each round of games of four — a new partner and new opponents, never a ' +
      'partnership a round could avoid repeating — and standings are individual. Asked when a ' +
      'rotating-partner division is made and when a round is generated. Off: none is created ' +
      'or generated.',
    source: 'PRD TRN-3; PRD §12 q1399, q1420; PDD §8.14',
    gates: [],
  }),
  define({
    key: 'tournaments_team_ties',
    description:
      'Table tennis team ties (TASK-245b): a team division whose every match is a tie of ' +
      'rubbers in the order of an ITTF team system (Swaythling, Corbillon, doubles first, best ' +
      'of seven or nine), each rubber recorded on its own, the tie ending once a team holds a ' +
      'majority. Asked when such a division is made and when a rubber is recorded. Off: none is ' +
      'created and no rubber is recorded.',
    source: 'PRD TRN-3, TRN-10; PRD §12 q1376, q1440–q1443; PDD §8.14',
    gates: [],
  }),
  define({
    key: 'tournaments_circuits',
    description:
      'Season circuits (TASK-248, R5): an organizer links divisions of their tournaments into one ' +
      'season, optionally on a venue league, and players earn points per finishing place from ' +
      'the circuit’s own points schedule. Off: no circuit is created or shown.',
    source: 'PRD TRN-3; PRD §12 q1400, q1401; PDD §8.14',
    gates: [],
  }),
  define({
    key: 'tournament_rating_exports',
    description:
      'Rating-body exports (TASK-248d): a tournament’s organizer or director downloads its ' +
      'results as DUPR’s match-import CSV (pickleball) or USATT’s Results Template rows (table ' +
      'tennis singles) — final, played results only, each match once, never a bye or a forfeit. ' +
      'Nothing is sent to DUPR or USATT. Off: the export routes answer 403 at `flag`.',
    source:
      'PRD TRN-12; PRD §12 q1360, q1450–q1452; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'tournament_ratings',
    description:
      'The JEIGER rating (TASK-248d): JEIGER’s own Glicko-2 rating per sport, computed from final ' +
      'played singles and doubles matches (never byes or forfeits) a rating period at a time and ' +
      'shown on profiles, labelled as JEIGER’s and not DUPR, UTR or USATT. Off: no match is ' +
      'recorded or rated, and the rating routes answer 404.',
    source:
      'PRD TRN-12; PRD §12 q1450, q1453; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'tournaments_offline_scoring',
    description:
      'Offline score replay (TASK-248, R5): scores a phone queued without a connection are ' +
      'replayed with their client id and the match version they were entered on; a conflict is ' +
      'kept for the organizer to apply or dismiss, never overwritten. Off: the replay is refused ' +
      'and the phone keeps its queue.',
    source: 'PRD TRN-6, TRN-7; PRD §12 q1402; PDD §8.14',
    gates: [],
  }),
  define({
    key: 'tournament_venue_holds',
    description:
      'Tournament tee-sheet holds (TASK-247b): an organizer asks a golf course to keep a round’s ' +
      'tee times or shotgun for the tournament — a venue booking whose subject is the ' +
      'tournament, decided by the course; once accepted the window is closed on the tee sheet. ' +
      'Off: no hold is asked (the routes refuse) and the course is booked directly, as before.',
    source:
      'PRD TRN-6, RST-7; PRD §12 q1412, q1413; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_rain_checks',
    description:
      'Rain checks and lost-time credits (TASK-243f): venue staff issue a credit (money, places or ' +
      'minutes) for a closure, an interrupted round or lost lane time, and redeem it against a ' +
      'later booking of the same organizer at the same venue; never a cash refund. Off: the rain ' +
      'check routes are refused.',
    source:
      'PRD RST-7; PRD §12 q1350; ADR-181 §5; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_external_booking',
    description:
      'External booking mode (TASK-243g): a venue offer may send organizers to its own booking ' +
      'site (a vetted https link); JEIGER then neither holds, requests nor charges, and the event ' +
      'keeps the venue as its place. A venue may also mark its booking system unavailable, which ' +
      'withdraws instant booking until it clears the mark. Off: both fields are refused and ignored.',
    source:
      'PRD BIZ-10, RST-7; PRD §12 q1350; ADR-181 §5; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'reviews_sport_criteria',
    description:
      'Sport-specific review criteria (TASK-243h): a review of a golf course or a bowling center ' +
      'may rate the sport’s criteria (course condition, greens, pace of play… / lanes, scoring, ' +
      'cleanliness…) beside its star rating — all of them after a finished booking there, only ' +
      'staff and booking accuracy after a cancelled one, which is not marked as played. Off: ' +
      'criteria are refused on a write and left out of every review.',
    source:
      'PRD REV-4; PRD §12 q1350; ADR-181 §5; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'venue_extras',
    description:
      'Priced extras with stock (TASK-243d): a venue sells carts, shoes or rental clubs beside an ' +
      'offer, an instant hold takes them for the slot while stock lasts, and they become lines of ' +
      'the facility payment. Off: the extras screen is refused and holds take no extras.',
    source:
      'PRD RST-6, RST-7; PRD §12 q1350; ADR-181 §5; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'reviews_verified_booking',
    description:
      'Verified-booking reviews (TASK-241g): a business review whose writer organized or attended ' +
      'an event the venue hosted (an accepted booking that has ended) is labelled Verified booking. ' +
      'Off: no label, and review.business_verified_only is not applied.',
    source:
      'PRD RST-5, EVT-22, BIZ-9, BIZ-10, REV-4; PRD §12 q1348; ADR-180; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'dashboard_category_sections',
    description:
      'The business dashboard follows the listing’s category (TASK-242): a sidebar section whose ' +
      'TAX-4 capability the categories are not eligible for (Reservations, Menus, AI Receptionist, ' +
      'Portfolio, Quotes, Venue, Bookings) is left out. Off: every section is drawn by role alone.',
    source:
      'PRD TAX-4, BIZ-1; PRD §12 q1349; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'canva',
    description:
      'Hosts connect their Canva account and design a Meetup cover in Canva; the export comes ' +
      'back through the upload pipeline (TASK-177). Off in production until Canva approves the app.',
    source:
      'PRD EVT-18; PRD §12 q1269, q1286; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: ['canva.design'],
  }),
  define({
    key: 'meetup_cohosts',
    description:
      'The creator of a Meetup Event invites co-hosts from friends and past guests; an accepted ' +
      'co-host edits the event (TASK-171). Off: no co-host list, and nobody edits as a co-host.',
    source:
      'PRD EVT-14; PRD §12 q1268, q1271; ' +
      'CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: ['event.cohosts'],
  }),
  define({
    key: 'invitation_style',
    description:
      'A Meetup Event has an Invitation Style — a poster, a colour, a font and an effect — drawn on ' +
      'its page, its invitations, its link preview and its emails (TASK-172). Off: the site’s own look.',
    source:
      'PRD EVT-15; PRD §12 q1261, q1272, q1273; ' +
      'CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: ['event.invitation_style.custom'],
  }),
  define({
    key: 'meetup_rsvp',
    description:
      'A Meetup Event takes RSVPs — Going, Maybe, Can’t Go — from its share link and signed-in ' +
      'people, with +1s, capacity and a waitlist, host approval and guest questions; a guest ' +
      'without an account proves an email (TASK-173). Off: a Meetup is its cost share alone.',
    source:
      'PRD RSVP-6, RSVP-7, RSVP-8, RSVP-9; PRD §12 q1260, q1262, q1274–q1276; ' +
      'CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'meetup_tickets',
    description:
      'A paid Meetup sells tickets through the ticket checkout: a guest says Going by buying ' +
      'one, a paid order places them on the guest list, and the checkout counts the guest ' +
      'list against the capacity (TASK-258c, PRD §12 q1486). Needs meetup_rsvp and ' +
      'event_ticketing. Off: a Meetup is free to answer, as before.',
    source:
      'PRD EVT-24, RSVP-1; PRD §12 q1486 (owner, 2026-12-04: "build them now"); ' +
      'CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'mobile_business',
    description:
      'Business work in the phone app: My businesses on the You tab, and the inbox (TASK-310). ' +
      'Off: the row is not drawn and a business alert opens the web dashboard in the browser.',
    source:
      'PRD BIZ-14; PDD §8.16; PRD §12 q1512; ' +
      'CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'meetup_guest_import',
    description:
      'A Meetup’s hosts invite guests by email — typed or a CSV/XLSX file, previewed with per-row ' +
      'problems — each with their own invitation link, Sent/SendError/DeliveryError/Unsubscribed ' +
      'in the guest list, resend and copy link (TASK-174). Needs meetup_rsvp.',
    source:
      'PRD NOT-3; PRD §12 q1277–q1279; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: ['event.guest_import'],
  }),
  define({
    key: 'meetup_reminders',
    description:
      'A published Meetup reminds its guests before the start — Maybe and unanswered at ' +
      'event.meetup_reminders.unansweredMinutes, Going at goingMinutes — unless its hosts turned ' +
      'reminders off (TASK-174). Needs meetup_rsvp.',
    source:
      'PRD NOT-4; PRD §12 q1280; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'meetup_blasts',
    description:
      'Organizer broadcasts reach a Meetup’s guests — Going, Maybe, Can’t Go, Invited — emailed ' +
      'guests included, within broadcast.event_blasts_max (TASK-174). Needs organizer_broadcasts ' +
      'and meetup_rsvp.',
    source:
      'PRD NOT-4; PRD §12 q1281; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: ['event.blast'],
  }),
  define({
    key: 'greeting_cards',
    description:
      'People make digital greeting cards from the Invitation Style pieces and a message, and ' +
      'share a view-only link once the text passes the policy scan (TASK-176).',
    source:
      'PRD EVT-17; PRD §12 q1285; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: ['greeting_card.create'],
  }),
  define({
    key: 'meetup_guest_media',
    description:
      'A Meetup’s signed-in guests add photos to its album while its hosts allow it, and a ' +
      'comment with a prohibited term is refused before it is stored (TASK-175). Needs ' +
      'meetup_rsvp.',
    source:
      'PRD EVT-16, MED-1; PRD §12 q1283, q1284; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'event_share_qr',
    description:
      'An event’s page and phone screen offer a QR code of its public link, as SVG and PNG (TASK-174).',
    source:
      'PRD EVT-13; PRD §12 q1282; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'page_upgrades',
    description:
      'The business page upgrades §25 sells (P82): the listing’s logo, its custom call to ' +
      'action and its photo slideshow, and a group’s logo and header. Off: the columns keep ' +
      'whatever was written and the page renders none of it.',
    source:
      'PRD PAGE-1; feature map §25, §9 ("logo (upgrade) … subscription eligibility for logo"); ' +
      'CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    // `branding` is the one catalogued key whose audience is both business and
    // organizer, which is exactly the shape §25 needs: the same purchase means
    // "brand your page" on a listing and on a group. §29's matrix names no
    // `page.logo`, so inventing one would be inventing a requirement (q544).
    gates: ['branding'],
  }),
  define({
    key: 'business_posts',
    description:
      'Business posts (P82): updates, promotions, seasonal notices and new-product ' +
      'announcements on a business’s own page, with scheduling, expiry and follower reach. ' +
      'Off: nothing can be written and nothing already written is shown.',
    source:
      'PRD PAGE-1; feature map §25 row 2; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    /*
     * **Gates no feature key, deliberately.** §29's entitlement matrix does not
     * name posts, so a post is a *permission* (`permission.marketing.manage`)
     * rather than a plan cell, and this flag is asked directly by the routes
     * the way `ads` is asked directly by the serving path. Inventing a
     * `posts` key to give this flag something to gate would be the matrix
     * growing a row no document wrote (q545).
     */
    gates: [],
  }),
  define({
    key: 'portfolio',
    description:
      'The portfolio (P82): albums of past work with before/after photos, a cost range, a ' +
      'timeline and a call to action. Off: no album can be written and none is shown.',
    source:
      'PRD PAGE-1; feature map §25 row 3; PRD TAX-4 (category eligibility); ' +
      'CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    // The plan's half is `portfolio`, which this flag gates at `can()` step 1;
    // the category's half is `CATEGORY_ELIGIBILITY_KEYS`, which the same
    // pipeline asks at step 3. A landscaper has a portfolio and a dentist's
    // category may say no.
    gates: ['portfolio'],
  }),
  define({
    key: 'sponsors',
    description:
      'Sponsor logos on a group page (P82): an organizer adds them, an administrator approves ' +
      'them, and only approved ones are ever shown. Off: none can be added and none is shown.',
    source:
      'PRD PAGE-1; feature map §25 row 5; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    // Organizer-audience only, because that is the `sponsors` key's audience:
    // a sponsor belongs to a group or a network, never to a business listing.
    gates: ['sponsors'],
  }),
  /*
   * P100a · `NET-1`. Feature map §27 row 2 — Pro Networks are P2 and nothing
   * about them existed before this task, so the switch that lets anyone found
   * one ships off. It gates the founding act only: a network an administrator
   * already approved keeps working for its admins and groups with the flag off,
   * the `event_templates` arrangement (turning a flag off must not strand what
   * people built).
   */
  define({
    key: 'pro_networks',
    description:
      'Founding a Pro Network (P100a): one profile over several groups, with Network Admins ' +
      'who can run every group in it. Off: nobody can found one; existing networks keep working.',
    source:
      'PRD NET-1; feature map §27 row 2; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: ['network.create'],
  }),
  /*
   * P101a · `ADS-3`. Founding an organization over several listings and running
   * a bulk update across its locations (feature map §27 row 1). One flag for
   * both: they are one system an operator turns on in a market, and the import
   * engine is meaningless without an organization to import into. Off:
   * nobody founds one or starts an import; existing organizations, their
   * locations and their team keep working (the `pro_networks` posture).
   */
  define({
    key: 'enterprise_organizations',
    description:
      'Enterprise organizations (P101a): a brand account over several listings, location ' +
      'groups, a team that reaches every location, and bulk updates. Off: nobody can found ' +
      'one or start an import; existing organizations keep working.',
    source:
      'PRD ADS-3; feature map §27 row 1; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: ['enterprise.organizations', 'enterprise.bulk'],
  }),
  /*
   * P101b · `ADS-3`. Two more flags rather than a wider one, because they fail
   * differently: a routing mistake sends leads to the wrong person, a feed
   * sends a listing's events to somebody else's server. Off: nobody saves a
   * rule set or registers a feed, **and nothing is routed** — a lead then
   * reaches the listing's inbox team as it always did; a registered feed keeps
   * being delivered (the `outbound_webhooks` posture: off stops new
   * registrations and strands nothing).
   */
  define({
    key: 'enterprise_lead_routing',
    description:
      'Enterprise lead routing (P101b): an organization’s rules deciding who handles each ' +
      'lead at its locations. Off: no rule set is saved and no lead is routed.',
    source:
      'PRD ADS-3; feature map §27 row 1; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: ['enterprise.routing'],
  }),
  define({
    key: 'enterprise_data_feeds',
    description:
      'Enterprise data feeds (P101b): signed webhooks an organization registers for every ' +
      'location. Off: no feed is registered; existing feeds keep being delivered.',
    source:
      'PRD ADS-3; feature map §27 row 1; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: ['enterprise.feeds'],
  }),
  /*
   * P101c · `ADS-3`. Off: no contract is accepted, no enterprise campaign is
   * built or submitted, **and none is served** — an Enhanced Profile stops
   * suppressing too, so switching it off returns every page to the auction. A
   * contract already accepted stays readable and its unbilled spend is still
   * invoiced: the switch stops new spending, it never strands money owed.
   */
  define({
    key: 'enterprise_ads',
    description:
      'Enterprise ads (P101c): an organization advertising under an enterprise contract — ' +
      'Enhanced Profiles, Showcase and Spotlight. Off: nothing is accepted, built or served.',
    source:
      'PRD ADS-3; feature map §26 row 4; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: ['enterprise.ads'],
  }),
  /*
   * P101d · `ADS-3`. Offline attribution is enterprise advertising's, so its
   * routes already ask `enterprise.ads`; this flag gates **nothing** in the
   * pipeline and is asked in the service, at every act that begins something —
   * a conversion key, a tracking number, a conversion heard — so an operator
   * can stop offline reporting without stopping the ads (the P87a shape).
   * A number already bought keeps forwarding calls: somebody may dial it.
   */
  define({
    key: 'ads_offline_attribution',
    description:
      'Offline attribution (P101d): the Conversion API, Store Visits and call-tracking numbers on ' +
      'enterprise campaigns. Off: no key or number is created and no conversion or visit is credited; ' +
      'existing numbers still forward calls.',
    source:
      'PRD ADS-3; feature map §26 row 4; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  /*
   * P101g · `ADS-3`. Audiences and retargeting, and the creative engine — two
   * flags, the P101d shape: each gates nothing in the pipeline (the routes
   * already ask `enterprise.ads`) and is asked in the service at every act
   * that begins something. Off, a campaign that names an audience is **not
   * served** (serving it to everybody would be the opposite of what was
   * bought, q997) and nothing is remembered for retargeting; with the engine
   * off, only each campaign's own creative serves.
   */
  define({
    key: 'ads_audiences',
    description:
      'Enterprise audiences and retargeting (P101g). Off: no audience is saved or changed, no viewer is ' +
      'remembered for retargeting, and a campaign that names an audience serves nothing.',
    source:
      'PRD ADS-3; feature map §26 row 4; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'ads_creative_engine',
    description:
      'Co-branded and dynamic-content creatives on enterprise campaigns (P101g). Off: no variant is ' +
      'created, submitted or approved by a partner, and only each campaign’s own creative serves.',
    source:
      'PRD ADS-3; feature map §26 row 4; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  /*
   * TASK-106e · `MON-3`. Syndicated and email advertising — two flags, the
   * P101g shape: §29's matrix sells no tier of either (q543), so each gates no
   * feature key and is asked in the service, under `ads`. Off, syndication
   * syncs nothing and **withdraws** every synced campaign at the next sweep
   * (spend at a network is not invoiced yet, q1127); off, an email carries no
   * unit and no booking is requested. Withdrawing, cancelling and reading are
   * never gated.
   */
  define({
    key: 'ads_syndication',
    description:
      'Syndicated advertising (P106e): businesses opting campaigns in to third-party ad networks. ' +
      'Off: nothing is opted in or synced, and campaigns already at a network are withdrawn.',
    source: 'Feature map §39 ("Syndicated / off-platform advertising"); PRD MON-3',
    gates: [],
  }),
  define({
    key: 'email_ads',
    description:
      'Email & newsletter advertising (P106e): sponsored units inside platform emails to free ' +
      'members, and the bookings that buy them. Off: no email carries a unit and no booking is requested.',
    source: 'Feature map §39 ("Email & newsletter advertising"); PRD MON-3',
    gates: [],
  }),
  /*
   * P83a · `QA-1`. Two flags, because they fail differently and an operator
   * needs to switch them off separately: a vendor incident is a reason to stop
   * sending review text to a model, and not a reason to stop people answering
   * each other's questions.
   *
   * Both gate **nothing** in the pipeline, because §29's matrix sells no Q&A
   * tier — asking, answering and voting are things every account does. Per
   * P82b, a flag with an empty `gates` list has nobody to ask it, so each is
   * read in the service with `FlagsService.isOn()`, the `AdServerService`
   * precedent. Seeded off.
   */
  define({
    key: 'business_qa',
    description:
      'Business Q&A: asking and answering questions on a business page, helpful votes, ' +
      'following a question. Off: nothing can be asked or answered and no section is shown. ' +
      'Which categories have a section at all is `qa.enabled_categories`.',
    source:
      'PRD QA-1; feature map §20 row 1; CLAUDE.md ("new capabilities ship behind flags defaulting off")',
    gates: [],
  }),
  define({
    key: 'ai_business_qa',
    description:
      'The AI answer above a business’s Q&A: a grounded answer over the listing, its existing ' +
      'answers and its reviews, with citations. Off: the section is not offered. Also off in ' +
      'effect wherever `ai.enabled` is false or no `qa.rag_prompt_key` prompt is registered.',
    source:
      'PRD QA-1; feature map §20 row 2 ("AI business Q&A (RAG over business data & reviews)"); §33',
    gates: [],
  }),
  /*
   * P84a · `AI-1`. Feature map §33's "New:" row gives the planner and gift
   * suggestions one administrator control between them — "Prompt config,
   * flags" — so each gets a flag and neither gets a feature key: §29's matrix
   * sells "AI events" (which is `event.ai_generate`, the planner's gate) and
   * "gifts" (`gift.send`), and a *new* key for either would refuse every
   * account at `can()`'s `plan` step rather than gate anything (q543).
   *
   * Both therefore gate nothing in the pipeline and are read in the service
   * with `FlagsService.isOn()` — the `ai_business_qa` arrangement one prompt
   * earlier. Seeded off, which is what lets the prompts be written, previewed
   * and priced before anybody is offered the feature. `ai.enabled` is above
   * both and switches them off whatever their targeting says.
   */
  define({
    key: 'ai_event_planner',
    description:
      'The AI event planner: a suggested venue, theme products and cost split for a draft. ' +
      'Off: the route answers that no plan is available. The capability §29 sells is ' +
      '`event.ai_generate`, the same quota the description drafter spends.',
    source:
      'PRD AI-1; feature map §33 ("New: AI event planner (suggest venue/products/cost split)")',
    gates: [],
  }),
  define({
    key: 'ai_gift_suggestions',
    description:
      'AI gift suggestions: products to give somebody, drawn from what the platform already ' +
      'offers the sender and grounded only in what is publicly readable about the recipient. ' +
      'Off: no suggestions are offered. Sending a gift at all is `gift.send`.',
    source: 'PRD AI-1, HOME-5; feature map §33 ("New: AI gift suggestions")',
    gates: [],
  }),
  /*
   * P84b · `AI-1`. The derived-text family, and its flags differ from every
   * flag above in **when** they are asked.
   *
   * These two gate text a machine wrote and nobody requested. So each is asked
   * twice: once by the job, which does not run with it off, and once by the
   * read, which does not render with it off. A person's words are not withdrawn
   * when a category is switched off (P83a's rule, and it is right) — but a
   * paragraph a model wrote is exactly what an operator who turns AI off means
   * to stop seeing, and a kill switch that leaves generated prose on every
   * business page is not a kill switch. `ai.enabled` sits above both and does
   * the same.
   *
   * Both gate nothing in `can()` and are read with `FlagsService.isOn()`
   * (P82b), because §29's matrix sells no tier of either and a new feature key
   * would refuse every account at `plan` rather than gate anything (q543).
   */
  define({
    key: 'ai_business_digest',
    description:
      'A business’s generated summary, its review highlights and its Popular Offerings — on the ' +
      'listing page and as the AI snippet on every result card. Off: no digest is written and ' +
      'none is rendered, whatever is already stored.',
    source:
      'PRD AI-1, BIZ-6; feature map §33 ("business summaries, review highlights & insights, ' +
      'Popular Offerings/dishes"); §9 (result card "AI snippet, popular offerings"); §5',
    gates: [],
  }),
  define({
    key: 'ai_lead_summaries',
    description:
      'The AI summary at the head of a quote-request thread in the business inbox. Off: no ' +
      'summary is written and `conversations.ai_summary` is not rendered.',
    source: 'PRD AI-1, INB-1; feature map §24 ("AI lead summary")',
    gates: [],
  }),
  /*
   * P84c · `AI-1`, `RPS-8`. The derived-text family's shape (asked twice, by
   * the job that writes and by the read that renders) applied to a game.
   *
   * It gates nothing in `can()` for the usual reason — §29's matrix sells no
   * tier of a joke — so it is read with `FlagsService.isOn()`. Its sibling
   * `ai_photo_feedback` is the one AI flag that does gate a key, and the
   * difference is exactly whether §29 sells the thing.
   *
   * The **other** thing this flag is not: it is not `RpsRoomEmote`'s cousin. An
   * emote is relayed between two players and is an id for that reason (PRD §12
   * q340); this is platform copy JEIGER authors and shows to both seats, the
   * standing `outcomeTextFor` already has.
   */
  define({
    key: 'rps_trash_talk',
    description:
      'The optional RPS trash-talk bot: one generated line about each resolved cycle, shown to ' +
      'both players. Platform copy, never a message from one player to the other. Off: no line ' +
      'is written and none is rendered, whatever is already stored.',
    source: 'PRD AI-1, RPS-8; feature map §33 ("New: … RPS trash-talk bot (optional)")',
    gates: [],
  }),
  /*
   * P86b · `RSVP-4`. CLAUDE.md requires a new capability to ship behind a flag
   * defaulting off, and this is the first `rsvp` flag that has a feature key to
   * name: §29's matrix sells "ticketing", so `gates` is **not** empty the way
   * `qr_checkin`'s and `event_waitlist`'s are, and `can()` asks it at step 1 on
   * every organizer route that carries `@Requires('event.ticketing')`.
   *
   * A buyer holds no such capability — buying a ticket is not something a plan
   * sells — so `TicketCheckoutService` asks the flag itself, in the buyer's own
   * context. That is what makes turning it off in one country stop sales there
   * rather than only stop organizers creating tiers.
   */
  define({
    key: 'event_ticketing',
    description:
      'Paid tickets: tiers and early-bird pricing, promo codes, Stripe checkout, refunds and ' +
      'the organizer payout. Off: no tier can be created or sold and no order can be placed; ' +
      'orders already paid for stand, and their holders keep their places and their QR.',
    source: 'Feature map §37, §14 row 5, §29 ("ticketing"); PRD RSVP-4; CLAUDE.md (Kubernetes)',
    gates: ['event.ticketing'],
  }),
  /*
   * P87c · `EVT-10`. §29's entitlement matrix sells **no tier** of Instant
   * Match, so it gets no feature key: one that no plan grants would refuse
   * every account at `can()`'s `plan` step rather than gate anything (PRD §12
   * q543, seventh sighting). `gates` is therefore empty the way `qr_checkin`'s
   * and `event_waitlist`'s are, and the flag is asked with
   * `FlagsService.isOn()` in `InstantMatchService` (P82b's rule: a flag with
   * an empty `gates` list has nobody to ask it).
   *
   * It is asked at **both** acts that begin something — minting a code and
   * scanning one — and at neither read, so switching it off stops new matches
   * rather than stranding the ones it already made.
   */
  define({
    key: 'instant_match',
    description:
      'Instant Match at events: an attendee shows a single-use dating code and another attendee ' +
      'scans it, which opens a match when both are in Date Mode. Off: no code can be minted and ' +
      'no scan is accepted; matches already made stand.',
    source: 'PRD EVT-10; feature map §11 row 14 ("Instant Match at events via QR")',
    gates: [],
  }),
  /*
   * P87d · `PROF-6`. §29's entitlement matrix sells **no tier** of
   * recommending a profile, so it gets no feature key: one that no plan grants
   * would refuse every account at `can()`'s `plan` step rather than gate
   * anything (PRD §12 q543, eighth sighting). `gates` is therefore empty the
   * way `instant_match`'s and `qr_checkin`'s are, and the flag is asked with
   * `FlagsService.isOn()` in `ProfileRecommendationService` (P82b's rule: a
   * flag with an empty `gates` list has nobody to ask it).
   *
   * It is asked at the two acts that **begin** something — minting a link and
   * accepting one — and at neither the read nor the revoke, so switching it
   * off stops new introductions rather than stranding a link somebody is
   * already holding or preventing its sender from turning it off.
   *
   * Its country targeting is what a market uses to decide whether `PROF-6`
   * runs there. `profile.recommendation_rules` is deliberately `global` for
   * that reason (ADR-109 §3).
   */
  define({
    key: 'profile_recommendations',
    description:
      'Recommend a profile to a friend: a single-use, expiring deep link that names an account ' +
      'only once its recipient accepts it. Off: no link can be minted and no link can be ' +
      'accepted; links already accepted stand and a sender can still revoke what they sent.',
    source: 'PRD PROF-6; feature map §2 row 22 ("Recommend profile to a friend, sharing flag")',
    gates: [],
  }),
  /*
   * P88a · `NOT-1`, `SOC-4`. §29's entitlement matrix sells **no tier** of
   * messaging your own members, so broadcasts get no feature key: one that no
   * plan grants would refuse every organizer at `can()`'s `plan` step rather
   * than gate anything (PRD §12 q543, ninth sighting). `gates` is empty and
   * `BroadcastService` asks the flag itself (P82b).
   *
   * Asked at the acts that **begin** something — the preview, the send and the
   * export — and never at the campaign history or a recipient's read, so
   * switching it off stops new broadcasts rather than hiding what was sent.
   */
  define({
    key: 'organizer_broadcasts',
    description:
      'Organizer broadcasts: a message from a group or event organizer to its members, ' +
      'attendees, one RSVP status, the waitlist or people they pick, plus the audience export. ' +
      'Off: nothing new can be sent or exported; broadcasts already sent stay readable.',
    source: 'Feature map §32 ("Organizer broadcasts"); PRD NOT-1, SOC-4',
    gates: [],
  }),
  /*
   * P100e · `NET-1`'s "member segmentation & campaigns" (feature map §27). A
   * saved segment is an audience of `organizer_broadcasts`, so a campaign asks
   * both flags; saving, changing and counting a segment ask this one. Like the
   * broadcasts it extends, §29 sells no tier of it (q933): `gates` is empty and
   * `SegmentService` asks the flag itself (P82b). Off: nothing new is saved,
   * counted or sent to a segment; the saved ones stay listed and deletable.
   */
  define({
    key: 'broadcast_segments',
    description:
      'Saved segments: rules over a group’s or a Pro Network’s members (groups, joined within, ' +
      'attended, RSVP status, interests), and broadcasts addressed to one. Off: none can be saved, ' +
      'counted or sent to; saved ones stay readable.',
    source: 'PRD NET-1; feature map §27 row 3 ("member segmentation & campaigns"), §32',
    gates: [],
  }),
  /*
   * P90d · §35 row 6's email and push campaigns. A capability §29 sells no
   * tier of, so it gates no feature key and the campaign service asks it
   * itself (P82b). Off: nothing new is sent; campaigns already sent stay
   * readable and a fan-out in flight finishes.
   */
  define({
    key: 'marketing_campaigns',
    description:
      'Platform email and push campaigns to every account that opted in to marketing in a country or a city. ' +
      'Off: nothing new can be sent; campaigns already sent stay readable.',
    source: 'Feature map §35 row 6, §40 (Notifications ▸ Campaigns); PRD CMS-1; PRD §12 q731',
    gates: [],
  }),
  /*
   * P91c · `INT-1`. Feature map §36 names "webhooks (retries, logs)" and §29's
   * matrix sells no tier of them, so they gate no feature key (a key no plan
   * grants would refuse every business at `can()`'s `plan` step — q543) and
   * the webhook service asks the flag itself (P82b). Asked at the acts that
   * **begin** something — registering an endpoint and fanning an event out —
   * and never at listing, editing, disabling or deleting what exists, nor at a
   * retry of a delivery already queued.
   */
  define({
    key: 'outbound_webhooks',
    description:
      'Outbound webhooks: businesses and the platform register HTTPS endpoints and receive signed ' +
      'events about a business. Off: no endpoint can be registered and no new event is sent; ' +
      'deliveries already queued finish their retries.',
    source: 'Feature map §36 row 1 ("webhooks (retries, logs)"); PRD INT-1',
    gates: [],
  }),
  /*
   * TASK-092g · feature map §39's value drivers. Both gate no feature key and
   * are asked in the service (P82b): a viewer does not *hold* the right to be
   * asked to go ad-free, and every account may ask for help — `support.priority`
   * decides the queue, never whether a request may be filed.
   */
  define({
    key: 'ads_free_upsell',
    description:
      'A "remove ads" prompt served beside sponsored units to a signed-in viewer, and an ad-free ' +
      'upgrade credited to the serve that prompted it. Off: no prompt is minted; checkouts carrying ' +
      'an older one are still credited until it expires.',
    source:
      'Feature map §39 ("Pay-to-remove-ads conversion … Upgrade prompt on ad slots"); PRD MON-2',
    gates: [],
  }),
  define({
    key: 'support_requests',
    description:
      'Members filing support requests from the app, routed by `support.priority` into the ' +
      'priority or standard queue. Off: no new request can be filed; the queue keeps working.',
    source: 'Feature map §39 ("support-tier routing (priority queue SLA)"), §38; PRD PLAN-2',
    gates: [],
  }),
  /*
   * TASK-106a · `MON-3`. §29's matrix sells no tier of certification (q543's
   * shape), so the flag gates no feature key and is asked in the service at the
   * two acts that begin something: applying, and opening a referred job.
   */
  define({
    key: 'certified_partners',
    description:
      'The Certified Partner Program: service businesses applying for certification and won ' +
      'Request-a-Quote leads opening referred jobs that owe a referral commission. Off: no ' +
      'application and no new referred job; members keep reporting values and disputing.',
    source: 'Feature map §39 ("Certified Partner Program"); PRD MON-3',
    gates: [],
  }),
  /*
   * TASK-106c · `MON-4`. §29's matrix sells no tier of an affiliate program
   * (q543's shape), so the flag gates no feature key and is asked in the
   * service at the acts that begin something: a business applying, a link
   * being made, a click being taken and a purchase being attributed.
   */
  define({
    key: 'affiliates',
    description:
      'Partnerships & affiliates: partners making affiliate links to products and venues, ' +
      'clicks on them, and purchases inside a cookie window earning `affiliate_commission`. ' +
      'Off: no new application, link, click or attribution; a refund still reverses a ' +
      'commission already earned.',
    source: 'Feature map §39 ("Partnerships & affiliates"); PRD MON-4',
    gates: [],
  }),
  /*
   * TASK-106d · `MON-3`. §29's matrix sells no tier of data licensing (q543's
   * shape), so the flag gates no feature key and is asked in the service at
   * the acts that begin something: a request, an offer, an acceptance and a
   * release. Reading what was already delivered is never gated.
   */
  define({
    key: 'data_licensing',
    description:
      'Data licensing: businesses requesting anonymised datasets, JEIGER offering licence terms, ' +
      'and releases delivered as an export or a feed. Off: no request, offer, acceptance or new ' +
      'release; releases already made can still be downloaded.',
    source: 'Feature map §39 ("Data licensing"); PRD MON-3',
    gates: [],
  }),
  /*
   * TASK-107a · `MON-4`. A platform switch rather than an audience: the
   * request's brand is resolved before anybody is known, so the brand
   * middleware asks it with no context and a targeted row resolves off.
   * §29's matrix sells no tier of a white-label deployment (q543's shape), so
   * it gates no feature key; the brand services ask it at the acts that begin
   * something (registering a brand, claiming a domain).
   */
  define({
    key: 'white_label',
    description:
      'White-label brands: requests resolved to a brand from a verified domain or the ' +
      '`x-jeiger-brand` header, its theme and feature set, and brands and domains being set up. ' +
      'Off: every request is the core JEIGER storefront and no brand or domain is added; ' +
      'brands and their settings are kept as they are.',
    source: 'Feature map §39 ("White-label / multi-brand deployments"); PRD MON-4; ADR-011',
    gates: [],
  }),
  /*
   * TASK-107c · `MON-4`. §29's matrix sells no tier of SDK licensing (q543's
   * shape), so the flag gates no feature key. The engine gateway asks it on
   * every call (a licensee's server is nobody, so no audience applies) and the
   * licence manager when a licence is issued or a key minted. Revoking a key,
   * suspending or ending a licence and reading usage are never gated.
   */
  define({
    key: 'sdk_licensing',
    description:
      'SDK licensing: licensees calling the RPS, matching and review engines with their licence keys, ' +
      'metered per engine. Off: every engine call is refused (`flag`) and no licence is issued or key ' +
      'minted; licences, keys and usage are kept as they are.',
    source: 'Feature map §39 ("Third-party technology / SDK licensing"); PRD MON-4; ADR-172',
    gates: [],
  }),
] as const;

/** Every feature flag JEIGER knows about. */
export const FLAG_KEYS = [
  ...phaseOneKeys,
  ...featureMapExampleKeys,
  ...sectionGatedKeys,
] as const satisfies readonly FlagKeyDefinition[];

export type FlagKey = (typeof FLAG_KEYS)[number]['key'];

export const FlagKeySchema = z.enum(
  FLAG_KEYS.map((definition) => definition.key) as unknown as readonly [FlagKey, ...FlagKey[]],
);

const byKey = new Map<string, FlagKeyDefinition>(
  FLAG_KEYS.map((definition) => [definition.key, definition]),
);

/** Look up a flag's definition, or `undefined` if it is not catalogued. */
export function flagKeyDefinition(key: string): FlagKeyDefinition | undefined {
  return byKey.get(key);
}

/** Narrow an arbitrary string to a `FlagKey` without throwing. */
export function isFlagKey(value: string): value is FlagKey {
  return byKey.has(value);
}

/**
 * Every flag that gates one entitlement feature key.
 *
 * PDD §6 step 1 in one call: `can()` denies with reason `flag` when any of
 * these is off. An empty result means the capability is not flag-gated, which
 * is the common case — most feature keys are governed by a plan alone.
 */
export function flagsGating(featureKey: FeatureKey): FlagKey[] {
  return FLAG_KEYS.filter((definition) =>
    (definition.gates as readonly string[]).includes(featureKey),
  ).map((definition) => definition.key);
}

/**
 * Every feature key that at least one flag gates, deduplicated.
 *
 * For the Super Admin console — "switching this off removes these
 * capabilities" — and for P14, which needs to know that everything *not* in
 * this list skips step 1 entirely rather than looking a flag up per request.
 */
export const FLAG_GATED_FEATURE_KEYS: readonly FeatureKey[] = [
  ...new Set(FLAG_KEYS.flatMap((definition) => definition.gates)),
];
