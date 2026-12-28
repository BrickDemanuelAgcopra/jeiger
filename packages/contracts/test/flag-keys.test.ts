import { describe, expect, expectTypeOf, it } from 'vitest';

import { FEATURE_KEYS, isFeatureKey, type FeatureKey } from '../src/feature-keys.js';
import {
  FLAG_GATED_FEATURE_KEYS,
  FLAG_KEYS,
  FlagKeySchema,
  flagKeyDefinition,
  flagsGating,
  isFlagKey,
  type FlagKey,
} from '../src/flag-keys.js';

/** The twenty keys `docs/IMPLEMENTATION_PLAN.md` P08 names, in its order. */
const P08_FLAG_KEYS = [
  'date_events',
  'rps_challenge',
  'gift_this',
  'masonry_home_v2',
  'ai_assistant',
  'menu_vision',
  'friends_enabled',
  'qr_checkin',
  'hybrid_events',
  'event_reviews',
  'member_dues',
  'opening_moves',
  'ai_photo_feedback',
  'travel_mode',
  'suggest_a_date',
  'bee_pilot',
  'calls',
  'virtual_goods',
  'talk_forum',
  'fundraising',
];

/** P43 · `EVT-1` ("each type individually flaggable"). ADR-051. */
const P43_FLAG_KEYS = ['network_events', 'event_templates', 'community_events', 'elite_events'];
/** P68: feature map §15 gives Liked You and Discover a feature flag in the Super Admin column. */
const P68_FLAG_KEYS = ['liked_you', 'discover'];
/** P69: feature map §15 gives Share Date a feature manager and a geo flag. */
const P69_FLAG_KEYS = ['share_date'];
/** P70: feature map §30's selfie and ID rows, and PRD §12.1 #5's per-region mandatory rule. */
const P70_FLAG_KEYS = ['photo_verification', 'id_verification', 'photo_verification_required'];
/** P71: feature map §19's chat extras and Review Before You Send, and §15's Snooze Mode. */
const P71_FLAG_KEYS = [
  'chat_gifs',
  'voice_notes',
  'question_game',
  'review_before_send',
  'snooze_mode',
];

/** P79's one: advertising, sold and served (`ADS-1`, `ADS-2`). */
const P79_FLAG_KEYS = ['ads'];
// P80 · `SVC-1`: Request a Quote, off until a rollout turns it on.
const P80_FLAG_KEYS = ['services'];
// P81 · `RST-1`: reservations, the remote waitlist and kiosk check-in.
const P81_FLAG_KEYS = ['restaurant'];
const P82_FLAG_KEYS = ['business_posts', 'page_upgrades', 'portfolio', 'sponsors'];
// P83a · `QA-1`: business Q&A, and the AI answer above it. Two, because a
// vendor incident is a reason to stop sending review text to a model and not
// a reason to stop people answering each other.
const P83_FLAG_KEYS = ['business_qa', 'ai_business_qa'];
// P84a · `AI-1`: the two §33 "New:" features whose only documented
// administrator control is "Prompt config, flags". Neither gates a feature
// key — §29 sells `event.ai_generate` and `gift.send`, and a new key would
// refuse everybody at the `plan` step rather than gate anything.
const P84_FLAG_KEYS = ['ai_event_planner', 'ai_gift_suggestions'];
// P84b · `AI-1`: the derived-text family. Two, and each is asked **twice** —
// once by the job that writes and once by the read that renders — because a
// paragraph a model wrote is exactly what an operator turning AI off means to
// stop seeing, unlike a person's words (P83a's rule, which is about people).
const P84B_FLAG_KEYS = ['ai_business_digest', 'ai_lead_summaries'];
// P84c · `AI-1`, `RPS-8`: the trash-talk bot. One, and the personal family
// adds none — `ai_photo_feedback` has been catalogued since P08 and P84c only
// gave it a reader. It is also the one AI flag that gates a feature key, which
// is exactly the difference between a capability §29 sells and one it does not.
const P84C_FLAG_KEYS = ['rps_trash_talk'];
// P85a · `MED-1`, `TS-3`: the media detectors, one switch for the whole vision
// pass. `menu_vision` is *not* here — it has been catalogued since P08 and its
// import is TASK-098's, so P85a gave it no reader either.
const P85A_FLAG_KEYS = ['media_ai_moderation'];
// P85b · `TS-3`: the five text detectors, one switch for the whole model pass.
// Its sibling above, and the same shape: no gates, asked by the service.
const P85B_FLAG_KEYS = ['trust_detectors'];
// P85d · `REV-3`: the guest experience survey. Gates nothing, for the reason
// its catalogue entry gives — §29's matrix sells no tier of it — so the service
// asks it, exactly as the two above do.
const P85D_FLAG_KEYS = ['guest_survey'];

// P86a · `RSVP-2`: the event waitlist. Gates nothing, for the reason its
// catalogue entry gives — `waitlist.priority` is the weighting *inside* the
// queue, so gating it here would leave the queue running unweighted rather than
// switched off — so `EventWaitlistService` asks it, as the four above do.
const P86A_FLAG_KEYS = ['event_waitlist'];
// P86b · `RSVP-4`: paid tickets. The one `rsvp` flag that **does** gate a
// feature key, because §29's matrix sells "ticketing" — so `can()` asks it at
// step 1 on the organizer's routes, and the buyer's checkout (which carries no
// capability of its own) asks it in the service.
const P86B_FLAG_KEYS = ['event_ticketing'];

// P87a · `EVT-10`. An organizer buying a boost of their own event, on top of
// `ads`. Its `gates` are empty and the service asks it, because §29's matrix
// sells no tier of "may boost an event" and `ads.campaigns` is
// `audience: ['business']` (PRD §12 q543).
const P87A_FLAG_KEYS = ['event_boost'];

// P87c · `EVT-10`. Instant Match at an event. `gates` empty and the service
// asks it, because §29's matrix sells no tier of it (q543, seventh sighting) —
// and asked at both acts that begin something, so switching it off stops new
// matches rather than stranding the ones it already made.
const P87C_FLAG_KEYS = ['instant_match'];

// P87d · `PROF-6`. Recommend a profile to a friend. `gates` empty and the
// service asks it, because §29's matrix sells no tier of it (q543, eighth
// sighting) — and asked at minting and accepting only, so switching it off
// stops new introductions rather than stranding a link somebody is holding or
// stopping its sender from turning it off.
const P87D_FLAG_KEYS = ['profile_recommendations'];
// P88a · `NOT-1`: organizer broadcasts, asked in the service (`gates: []`).
const P88A_FLAG_KEYS = ['organizer_broadcasts'];
// P90d · platform email/push campaigns, asked in the service (`gates: []`).
const P90D_FLAG_KEYS = ['marketing_campaigns'];
// P91c · `INT-1`: outbound webhooks, asked in the service (`gates: []`).
const P91C_FLAG_KEYS = ['outbound_webhooks'];
/** TASK-092g · feature map §39's value drivers, both asked in the service. */
const P92G_FLAG_KEYS = ['ads_free_upsell', 'support_requests'];
// P99a · `AIP-1`: the AI Receptionist / Host. It **gates** `receptionist`, the
// add-on §29 sells, so `can()` asks it at step 1 (the `restaurant` shape).
const P99A_FLAG_KEYS = ['ai_receptionist'];
// P100a · `NET-1`: founding a Pro Network. It gates `network.create` at step 1.
const P100A_FLAG_KEYS = ['pro_networks'];
// P100d · `NET-1`: the registration form builder, asked in the service (`gates: []`).
const P100D_FLAG_KEYS = ['registration_form_builder'];
/** P100e · `NET-1`: saved segments and campaigns to them, seeded off. */
const P100E_FLAG_KEYS = ['broadcast_segments'];
// P101a · `ADS-3`: organizations and bulk updates. It gates both enterprise keys at step 1.
const P101A_FLAG_KEYS = ['enterprise_organizations'];
// P101b · `ADS-3`: lead routing and data feeds, each its own switch (ADR-142).
const P101B_FLAG_KEYS = ['enterprise_lead_routing', 'enterprise_data_feeds'];
// P101c · `ADS-3`: enterprise ads (ADR-143).
const P101C_FLAG_KEYS = ['enterprise_ads'];
// P101d · `ADS-3`: offline attribution, asked in the service (ADR-144).
const P101D_FLAG_KEYS = ['ads_offline_attribution'];
// P101g · `ADS-3`: audiences and the creative engine, asked in the services (ADR-145).
const P101G_FLAG_KEYS = ['ads_audiences', 'ads_creative_engine'];
// P106a · `MON-3`: the Certified Partner Program, asked in the services (ADR-162).
const P106A_FLAG_KEYS = ['certified_partners'];
const P106C_FLAG_KEYS = ['affiliates'];
// P106d · `MON-3`: data licensing, asked in the services (ADR-165).
const P106D_FLAG_KEYS = ['data_licensing'];
// P106e · `MON-3`: syndicated and email advertising, asked in the services (ADR-166).
const P106E_FLAG_KEYS = ['ads_syndication', 'email_ads'];
// P107a · `MON-4`: white-label brands, the platform switch (ADR-011).
const P107A_FLAG_KEYS = ['white_label'];
// TASK-107c · `MON-4`: SDK licensing, asked at the gateway and when a licence or key begins (ADR-172).
const P107C_FLAG_KEYS = ['sdk_licensing'];
/** TASK-132 · `HOME-9`: product comments, asked in the service. */
const TASK131_FLAG_KEYS = ['product_comments'];
/** TASK-170 · `EVT-11`, `EVT-13`: the invitee picker and link previews (PRD §12 q1266, q1267). */
const TASK170_FLAG_KEYS = ['event_invitee_picker', 'event_link_previews'];
/** TASK-193 · `HOME-3`: the masonry page's payable-business set (PRD §12 q1302, q1304). */
const TASK193_FLAG_KEYS = ['gift_payable_shops'];
/** TASK-177 · `EVT-18` (PRD §12 q1269, q1286). */
const TASK177_FLAG_KEYS = ['canva'];
const TASK171_FLAG_KEYS = ['meetup_cohosts'];
/** TASK-210 · `PAY-2`: buying consumables packs (PRD §12 q1337). */
const TASK210_FLAG_KEYS = ['consumables'];
/** TASK-198b · `PLAN-2`: business capabilities resolve from the business (ADR-176). */
const TASK198B_FLAG_KEYS = ['business_plan_holder'];
/** TASK-217 · `PLAN-2`: group and network capabilities resolve from the organizer (ADR-177). */
const TASK217_FLAG_KEYS = ['organizer_plan_holder'];
const TASK172_FLAG_KEYS = ['invitation_style'];
const TASK173_FLAG_KEYS = ['meetup_rsvp'];
/** TASK-174 · `NOT-3`, `NOT-4`, `EVT-13` (PRD §12 q1277–q1282). */
/** TASK-175 · `EVT-16` (PRD §12 q1283, q1284). */
const TASK175_FLAG_KEYS = ['meetup_guest_media'];
/** TASK-176 · `EVT-17` (PRD §12 q1285). */
const TASK176_FLAG_KEYS = ['greeting_cards'];
/** TASK-222 · `CS-8`: a venueless Meetup pays its organizer (PRD §12 q1341, q1342). */
const TASK222_FLAG_KEYS = ['meetup_organizer_payee'];
/** TASK-240 · `TAX-5`, `BIZ-8`, `EVT-21`: venue types (PRD §12 q1347). */
const TASK240_FLAG_KEYS = ['venue_types'];
/** TASK-241 · `RST-5`, `EVT-22`, `BIZ-9`, `BIZ-10`, `REV-4`: the court marketplace (PRD §12 q1348). */
const TASK241_FLAG_KEYS = [
  'venue_units',
  'venue_shared_space',
  'venue_instant_book',
  'venue_facility_payment',
  'venue_tiers',
  'venue_location_only',
  'reviews_verified_booking',
];
/** TASK-242 · `TAX-4`: the dashboard follows the listing's category (PRD §12 q1349). */
const TASK242_FLAG_KEYS = ['dashboard_category_sections'];
/** TASK-258c (q1486): a paid Meetup sells tickets. */
const TASK258C_FLAG_KEYS = ['meetup_tickets'];
/** TASK-310 · `BIZ-14`: business work in the phone app (q1512). */
const TASK310_FLAG_KEYS = ['mobile_business'];
/** TASK-243c–h, m–p · `RST-6`, `RST-7`, `BIZ-10`, `REV-4`, `MON-3`: tee sheets, extras, quotes, rain checks, leagues, session extensions, dynamic pricing, the lane waitlist, external booking, review criteria (q1350, q1351, q1430, q1460, q1465). */
const TASK243_FLAG_KEYS = [
  'venue_tee_sheets',
  'venue_extras',
  'venue_quotes',
  'venue_rain_checks',
  'venue_leagues',
  'venue_session_extensions',
  'venue_dynamic_pricing',
  'venue_waitlist',
  'venue_external_booking',
  'reviews_sport_criteria',
];
/** TASK-280/282 · `EVT-25`, `EVT-26`: the availability calendar and paying a venue by QR (q1493, q1494). */
const TASK280_FLAG_KEYS = [
  'venue_availability_calendar',
  'venue_manual_payment',
  'venue_promo_codes',
];
/** TASK-244b · `TRN-1`: tournaments, and one flag per sport (q1355, q1361). */
const TASK244_FLAG_KEYS = [
  'tournaments',
  'tournaments_pickleball',
  // TASK-245 · `TRN-10`: R2's two sports (q1372, q1373).
  'tournaments_tennis',
  'tournaments_table_tennis',
  // TASK-246 · `TRN-10`: R3's two team sports (q1381, q1382).
  'tournaments_volleyball',
  'tournaments_basketball',
  // TASK-247 · `TRN-10`: R4's golf and bowling (q1387–q1395).
  'tournaments_golf',
  'tournaments_bowling',
  // TASK-248 · `TRN-3`, `TRN-6`: R5's Swiss, circuits and offline replay (q1396–q1402).
  'tournaments_swiss',
  'tournaments_circuits',
  'tournaments_offline_scoring',
  // TASK-247b · `TRN-6`, `RST-7`: a round's tee sheet held for a tournament (q1412).
  'tournament_venue_holds',
  // TASK-248a · `TRN-3`: rotating-partner divisions stored and scored (q1420).
  'tournaments_rotating',
  // TASK-245b · `TRN-3`, `TRN-10`: table tennis team ties (q1440).
  'tournaments_team_ties',
  // TASK-248d · `TRN-12`: rating-body exports and the JEIGER rating (q1450).
  'tournament_rating_exports',
  'tournament_ratings',
];
const TASK174_FLAG_KEYS = [
  'meetup_guest_import',
  'meetup_reminders',
  'meetup_blasts',
  'event_share_qr',
];

describe('FLAG_KEYS', () => {
  it('contains no duplicate keys', () => {
    const keys = FLAG_KEYS.map((definition) => definition.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('is exactly the twenty keys P08 seeds, P43’s four event kinds, P68’s two, P69’s one, P70’s three, P71’s five, P79’s one, P80’s one, P81’s one, P82’s four, P83a’s two, P84a’s two, P84b’s two, P84c’s one, P85’s three, P86a’s one, P86b’s one, P87a’s one, P87c’s one, P87d’s one, P88a’s one, P90d’s one, P91c’s one, P92g’s two, P99a’s one, P100a’s one, P100d’s one, P100e’s one, P101a’s one, P101b’s two, P101c’s one, P101d’s one, P106a’s one, P106c’s one, P106d’s one, P106e’s two, P107a’s one and TASK-107c’s one, and no more', () => {
    // Both directions on purpose: a missing key breaks a rollout PDD §19 plans,
    // and an *extra* one is a flag nobody agreed to ship behind.
    expect(FLAG_KEYS.map((definition) => definition.key).toSorted()).toEqual(
      [
        ...P08_FLAG_KEYS,
        ...P43_FLAG_KEYS,
        ...P68_FLAG_KEYS,
        ...P69_FLAG_KEYS,
        ...P70_FLAG_KEYS,
        ...P71_FLAG_KEYS,
        ...P79_FLAG_KEYS,
        ...P80_FLAG_KEYS,
        ...P82_FLAG_KEYS,
        ...P81_FLAG_KEYS,
        ...P83_FLAG_KEYS,
        ...P84_FLAG_KEYS,
        ...P84B_FLAG_KEYS,
        ...P84C_FLAG_KEYS,
        ...P85A_FLAG_KEYS,
        ...P85B_FLAG_KEYS,
        ...P85D_FLAG_KEYS,
        ...P86A_FLAG_KEYS,
        ...P86B_FLAG_KEYS,
        ...P87A_FLAG_KEYS,
        ...P87C_FLAG_KEYS,
        ...P87D_FLAG_KEYS,
        ...P88A_FLAG_KEYS,
        ...P90D_FLAG_KEYS,
        ...P91C_FLAG_KEYS,
        ...P92G_FLAG_KEYS,
        ...P99A_FLAG_KEYS,
        ...P100A_FLAG_KEYS,
        ...P100D_FLAG_KEYS,
        ...P100E_FLAG_KEYS,
        ...P101A_FLAG_KEYS,
        ...P101B_FLAG_KEYS,
        ...P101C_FLAG_KEYS,
        ...P101D_FLAG_KEYS,
        ...P101G_FLAG_KEYS,
        ...P106A_FLAG_KEYS,
        ...P106C_FLAG_KEYS,
        ...P106D_FLAG_KEYS,
        ...P106E_FLAG_KEYS,
        ...P107A_FLAG_KEYS,
        ...P107C_FLAG_KEYS,
        ...TASK131_FLAG_KEYS,
        ...TASK170_FLAG_KEYS,
        ...TASK193_FLAG_KEYS,
        ...TASK177_FLAG_KEYS,
        ...TASK171_FLAG_KEYS,
        ...TASK210_FLAG_KEYS,
        ...TASK198B_FLAG_KEYS,
        ...TASK217_FLAG_KEYS,
        ...TASK172_FLAG_KEYS,
        ...TASK173_FLAG_KEYS,
        ...TASK174_FLAG_KEYS,
        ...TASK175_FLAG_KEYS,
        ...TASK176_FLAG_KEYS,
        ...TASK222_FLAG_KEYS,
        ...TASK240_FLAG_KEYS,
        ...TASK241_FLAG_KEYS,
        ...TASK242_FLAG_KEYS,
        ...TASK243_FLAG_KEYS,
        ...TASK244_FLAG_KEYS,
        ...TASK258C_FLAG_KEYS,
        ...TASK310_FLAG_KEYS,
        ...TASK280_FLAG_KEYS,
      ].toSorted(),
    );
  });

  it('sources every key', () => {
    for (const definition of FLAG_KEYS) {
      expect(definition.source, `${definition.key} has no source`).not.toBe('');
      expect(definition.description, `${definition.key} has no description`).not.toBe('');
    }
  });

  it('gates only real feature keys', () => {
    // The `gates` field is typed `readonly FeatureKey[]`, so this is a runtime
    // restatement of a compile-time rule — worth keeping because the catalogue
    // is also read by the admin console through JSON, where the type is gone.
    for (const definition of FLAG_KEYS) {
      for (const gated of definition.gates) {
        expect(isFeatureKey(gated), `${definition.key} gates unknown ${gated}`).toBe(true);
      }
    }
  });

  it('maps the three PDD §19 Phase 1 flags to their entitlement keys', () => {
    expect(flagsGating('event.create.date')).toEqual(['date_events']);
    expect(flagsGating('rps.challenge')).toEqual(['rps_challenge']);
    expect(flagsGating('gift.send')).toEqual(['gift_this']);
  });

  it('gates the coin economy behind virtual_goods (P102a, PDD §19 step 3)', () => {
    expect(flagsGating('rps.cosmetics')).toEqual(['virtual_goods']);
  });

  it('returns no flags for a feature key nothing gates', () => {
    // Most capabilities are governed by a plan alone; PDD §6 step 1 must not
    // invent a flag for them.
    expect(flagsGating('badges')).toEqual([]);
  });

  it('lists every gated feature key once', () => {
    expect(new Set(FLAG_GATED_FEATURE_KEYS).size).toBe(FLAG_GATED_FEATURE_KEYS.length);

    const gatedFromCatalogue = FLAG_KEYS.flatMap((definition) => definition.gates);
    expect(FLAG_GATED_FEATURE_KEYS.toSorted()).toEqual([...new Set(gatedFromCatalogue)].toSorted());
  });

  it('leaves a share of feature keys unflagged', () => {
    // A sanity bound rather than an exact number: if a later prompt wires every
    // feature key to a flag, `can()` step 1 becomes a lookup on every request
    // and this should be a deliberate decision, not a drift.
    // Half until 2026-10-31, when the Meetup lane's switches (TASK-172..176:
    // custom style, guest import, blasts, greeting cards) made it 38 of 75. Flag
    // records are read through `FlagsService`'s cache, so the bound moves to two
    // thirds, deliberately; the next move needs the same reasoning.
    expect(FLAG_GATED_FEATURE_KEYS.length).toBeLessThan((FEATURE_KEYS.length * 2) / 3);
  });
});

describe('flagKeyDefinition / isFlagKey', () => {
  it('finds a catalogued key', () => {
    expect(flagKeyDefinition('masonry_home_v2')?.gates).toEqual([]);
    expect(isFlagKey('masonry_home_v2')).toBe(true);
  });

  it('rejects an uncatalogued key', () => {
    // `ai_photo_feedback.US` is how feature map §37 writes it; the region is
    // targeting, so the suffixed form must not resolve.
    expect(flagKeyDefinition('ai_photo_feedback.US')).toBeUndefined();
    expect(isFlagKey('ai_photo_feedback.US')).toBe(false);
    expect(FlagKeySchema.safeParse('ai_photo_feedback.US').success).toBe(false);
  });
});

describe('types', () => {
  it('closes FlagKey over the catalogue', () => {
    expectTypeOf<'date_events'>().toExtend<FlagKey>();
    expectTypeOf<FlagKey>().toExtend<string>();
    expectTypeOf<(typeof FLAG_KEYS)[number]['gates'][number]>().toExtend<FeatureKey>();
  });
});
