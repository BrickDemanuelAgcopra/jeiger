import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  CONFIG_KEYS,
  CONFIG_KEYS_WITHOUT_DEFAULT,
  ConfigKeySchema,
  configKey,
  parseConfigValue,
  type ConfigKey,
  type ConfigValueOf,
} from '../src/config-keys.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../src/pagination.js';

describe('CONFIG_KEYS', () => {
  it('contains no duplicate keys', () => {
    const keys = CONFIG_KEYS.map((definition) => definition.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('covers all sixteen PDD §21 keys', () => {
    for (const key of [
      'rps.best_of',
      'rps.cycle_minutes',
      'rps.reminders',
      'rps.double_no_pick',
      'rps.outage_grace_minutes',
      'rps.render_mode',
      'event.max_participants',
      'event.counter_proposal_max_rounds',
      'event.invite_expiry_hours',
      'event.charge_at',
      'event.counter.auto_reverify_venue',
      'date_event.require_match',
      'costshare.pct_steps',
      'gift.expiry_days',
      'masonry_featured_ratio',
      'venue.request_on_send',
    ]) {
      expect(configKey(key), `${key} is missing from the catalogue`).toBeDefined();
    }
  });

  it('covers all eight dating rules the P07 prompt names', () => {
    for (const key of [
      'match.default_expiry_hours',
      'match.extend_hours',
      'match.extend_limit',
      'dating.daily_like_quota',
      'discover.recommended_count',
      'discover.refresh_time',
      'snooze.durations',
      'dating.weights',
      // P50. Feature map §11 and §19 list comment and chat "retention" and
      // state no period — the `messaging.retention_days` argument (PRD §12 q288).
      'event.chat_retention_days',
      'event.comment_retention_days',
    ]) {
      expect(configKey(key), `${key} is missing from the catalogue`).toBeDefined();
    }
  });

  it('covers every setting feature map §38 names in its Central Settings row', () => {
    // One assertion per phrase in the §38 row, in the order §38 writes them, so
    // a reviewer can check the list against the document rather than the code.
    for (const key of [
      'site.name',
      'site.logo_url',
      'site.favicon_url',
      'site.brand_colors',
      'locale.default_currency',
      'locale.date_format',
      'locale.time_format',
      'search.default_radius_km',
      'search.default_result_count',
      'review.rating_scale_max',
      'review.min_length',
      'media.max_images_per_entity',
      'catalog.max_categories_per_business',
      'catalog.max_services_per_business',
      'quote.expiry_days',
      'reservation.interval_minutes',
      'waitlist.max_parties',
      'messaging.max_message_length',
      'throttle.buckets',
      'ai.models',
      'ai.prompt_pack_version',
      'moderation.thresholds',
      'moderation.blur_thresholds',
      'ranking.weights',
      'recommendation.weights',
      'ads.weights',
      'tax.default_rate_bps',
      'commerce.fee_schedule_ref',
      'maintenance.enabled',
      'api.supported_versions',
      'cron.schedules',
      'upload.max_image_bytes',
      'security.password_min_length',
    ]) {
      expect(configKey(key), `${key} is missing from the catalogue`).toBeDefined();
    }
  });

  it('catalogues the notification engine’s rules (NOT-1, P09)', () => {
    // TASK-112 (q1222): SES over the SMTP adapter is the primary; SendGrid and
    // Brevo are fallbacks that only count once a key is sealed for them.
    expect(configKey('notification.email_provider_order')?.default).toEqual([
      'smtp',
      'sendgrid',
      'brevo',
    ]);
    expect(configKey('notification.default_locale')?.default).toBe('en');
    // PDD §12 fixes both halves of a deep link; they are configuration so a
    // white-label brand (MON-4) can change them without a deploy.
    expect(configKey('notification.deep_link_scheme')?.default).toBe('jeiger');
    expect(configKey('notification.web_base_url')?.default).toBe('https://jeiger.com');
    expect(configKey('notification.inbox_retention_days')?.default).toBe(365);
    // Telnyx support's advice (TASK-111c): 30 s cancelled a carrier failover.
    expect(configKey('notification.voice_otp_ring_seconds')?.default).toBe(60);
  });

  it('holds the voice OTP ring time to the 5–120 s Telnyx accepts, in whole seconds', () => {
    for (const ok of [5, 60, 120]) {
      expect(parseConfigValue('notification.voice_otp_ring_seconds', ok).success).toBe(true);
    }
    for (const bad of [4, 121, 0, -1, 60.5, '60', null]) {
      expect(parseConfigValue('notification.voice_otp_ring_seconds', bad).success).toBe(false);
    }
  });

  it('refuses a deep-link scheme that is not a URI scheme', () => {
    expect(parseConfigValue('notification.deep_link_scheme', 'jeiger://').success).toBe(false);
    expect(parseConfigValue('notification.deep_link_scheme', 'JEIGER').success).toBe(false);
    expect(parseConfigValue('notification.deep_link_scheme', 'jeiger').success).toBe(true);
  });

  it('refuses an email provider the adapters do not implement', () => {
    expect(parseConfigValue('notification.email_provider_order', ['mailgun']).success).toBe(false);
    expect(parseConfigValue('notification.email_provider_order', []).success).toBe(false);
    expect(parseConfigValue('notification.email_provider_order', ['smtp']).success).toBe(true);
  });

  it('carries the defaults feature map §15 states for the dating rules', () => {
    expect(configKey('discover.refresh_time')?.default).toBe('09:00');
    // "24h/72h/1wk/indefinite" — `null` is indefinite.
    expect(configKey('snooze.durations')?.default).toEqual([24, 72, 168, null]);
    expect(configKey('messaging.note_max_length')?.default).toBe(150);
    expect(configKey('review.rating_scale_max')?.default).toBe(5);
  });

  it('reuses the page-size constants rather than restating them', () => {
    // The same numbers in two places is how a "result count" setting and the
    // pagination it configures drift apart.
    expect(configKey('search.default_result_count')?.default).toBe(DEFAULT_PAGE_SIZE);
    expect(configKey('search.max_result_count')?.default).toBe(MAX_PAGE_SIZE);
  });

  it('never lets a fee amount into the config table', () => {
    // CLAUDE.md, Money: every charge resolves via `fee_schedule`. §38's
    // "commission/fees" is therefore a pointer at that table plus the
    // resolution order, and must stay one.
    expect(configKey('commerce.fee_schedule_ref')?.default).toEqual({
      table: 'fee_schedule',
      resolution_order: ['partner', 'plan', 'region', 'global'],
    });
    expect(
      parseConfigValue('commerce.fee_schedule_ref', { table: 'fees', amount: 250 }).success,
    ).toBe(false);
  });

  it('cites a source for every key', () => {
    for (const definition of CONFIG_KEYS) {
      expect(definition.source, definition.key).not.toBe('');
    }
  });

  it('carries every documented default from PDD §21', () => {
    expect(configKey('rps.best_of')?.default).toBe(3);
    expect(configKey('rps.cycle_minutes')?.default).toBe(30);
    expect(configKey('rps.reminders')?.default).toEqual([10, 1]);
    expect(configKey('rps.double_no_pick')?.default).toBe('replay');
    expect(configKey('event.max_participants')?.default).toBe(50);
    expect(configKey('event.counter_proposal_max_rounds')?.default).toBe(3);
    expect(configKey('event.invite_expiry_hours')?.default).toBe(72);
    expect(configKey('event.charge_at')?.default).toBe('on_confirm');
    expect(configKey('date_event.require_match')?.default).toBe(true);
    expect(configKey('event.counter.auto_reverify_venue')?.default).toBe(false);
    expect(configKey('venue.request_on_send')?.default).toBe(false);
    expect(configKey('gift.expiry_days')?.default).toBe(90);
    expect(configKey('costshare.pct_steps')?.default).toEqual([
      10, 20, 30, 40, 50, 60, 70, 80, 90, 100,
    ]);
  });

  it('validates every declared default against its own schema', () => {
    for (const definition of CONFIG_KEYS) {
      if (definition.default === undefined) continue;
      const parsed = definition.schema.safeParse(definition.default);
      expect(parsed.success, `${definition.key} default does not satisfy its schema`).toBe(true);
    }
  });

  it('parses every default to itself, since a seeded row is read back through the schema', () => {
    /*
     * P99d · `ConfigStore.get` parses a stored row with the key's schema, so a
     * default the schema *transforms* (a trim, a coercion) is not the value a
     * seeded database answers. `receptionist.host_phrases`' `inArea` shipped as
     * " in {{area}}" and was spoken "7:00 PMin Patio" on every seeded database.
     */
    for (const definition of CONFIG_KEYS) {
      if (definition.default === undefined) continue;
      const parsed = definition.schema.safeParse(definition.default);
      expect(parsed.success && parsed.data, `${definition.key} changes when parsed`).toEqual(
        definition.default,
      );
    }
  });

  it('leaves undefaulted exactly the values that are product or legal decisions', () => {
    // Rule 2, enumerated. PRD §12 question 7 covers the two dating entries
    // (`dating.weights` left the list at P65 — ADR-073, the ADR-030 argument);
    // ADR-014 covers the rest. A key joining or leaving this list is a product
    // decision and has to be made deliberately, which is what this assertion
    // forces — an added key with no default fails here rather than silently
    // becoming unreadable at runtime.
    expect(CONFIG_KEYS_WITHOUT_DEFAULT.toSorted()).toEqual([
      // P79. Feature map §39's "low daily minimum" names no number, and a
      // budget cap is what bounds a postpaid advertiser's exposure — a
      // commercial decision (PRD §12 q506). Campaigns cannot be submitted
      // until it is set.
      'ads.budget_limits',
      // P106e. How many email ad units one person may receive, and over how
      // long, is a decision about people's inboxes no document makes (q1124).
      'ads.email.frequency_cap',
      // P21's entry, typed by P79: the auction's weights and CTR prior. An
      // unweighted auction serves nothing (PRD §12 q500).
      'ads.weights',
      // TASK-106i. How long an affiliate commission waits before it is paid
      // decides when somebody is paid, and no document states it (q1155).
      // Nothing is paid out until it is set.
      'affiliates.payout_hold_days',
      // P27. Which vendor answers each capability, and what a model costs.
      // Both are purchasing decisions — the first is also a data-residency
      // one — and a guess here would ship either as behaviour. A capability
      // with no provider refuses rather than falling back to another vendor.
      // (`_` sorts before `s`, so `ai.model_pricing` precedes `ai.models`.)
      'ai.model_pricing',
      'ai.models',
      'ai.providers',
      // P26. Feature map §28 says "country restrictions" and "currencies" and
      // names neither; which markets JEIGER may open a payout account in, and
      // which currencies it settles in, are licensing and treasury
      // determinations. An empty array would read as "everywhere" to the
      // resolver, so the key has no default at all and Connect onboarding
      // answers 503 until an administrator writes one.
      'billing.connect_countries',
      'billing.connect_currencies',
      // TASK-107i. How long a brand operator's share waits before it is paid
      // is affiliates.payout_hold_days' decision again (q1182). Nothing is
      // paid out until it is set.
      'brand.rev_share_hold_days',
      // P106d. The fewest people a licensed cell may hold is a privacy decision
      // no document makes; nothing is released until it is written (q1116).
      'data_licensing.k_min',
      'dating.daily_like_quota',
      // P68. Feature map §15 names Spotlight's "duration" and "multiplier" and
      // states neither; a Spotlight is refused until both are set (PRD §12 q390).
      'dating.spotlight_minutes',
      'dating.spotlight_multiplier',
      // P103a. Feature map §14 row 7 names "min/max" for dues and gives no
      // number; unset is no bound, `ticket.price_limits`' posture (q1029).
      'dues.amount_limits',
      // P50. Feature map §11 and §19 list comment and chat "retention" and
      // state no period — the `messaging.retention_days` argument (PRD §12 q288).
      'event.chat_retention_days',
      'event.comment_retention_days',
      // P103b. Feature map §14 row 6 states no bound on a gift; unset is no
      // bound, the dues posture (q1042).
      'fundraising.amount_limits',
      // TASK-332. How many automatic messages a business may send a customer
      // and how soon. A decision about people's inboxes no document makes, so
      // inbox automation is closed until it is written (PRD §12 q1520).
      'inbox.automation_rules',
      // P67. Feature map §32 names the "expiring match" notice and no offset;
      // an unset key sends no notice rather than one at an invented hour.
      'match.expiring_notice_hours',
      'match.extend_limit',
      // P24. Feature map §19 and §24 both list "retention" as an administrator
      // control and neither states a period; a default here would start
      // deleting people's messages on a date this repository invented.
      'messaging.retention_days',
      // P85a. The Private Detector's blur threshold. The number at which a
      // platform starts hiding people's photographs from each other is a
      // product decision, and with neither map set no model is asked at all.
      'moderation.blur_thresholds',
      'moderation.thresholds',
      // P91b. Feature map §39 says "abuse controls" and names no pattern or
      // number. A count that opens a Trust & Safety case about a business is
      // `trust.detector_thresholds`' decision again; unset, the scan reads
      // nothing (PRD §12 q762).
      'public_api.abuse_thresholds',
      'ranking.weights',
      'recommendation.weights',
      // TASK-330. How long a venue has to charge or waive a no-show or
      // late-cancellation fee. No document states the days, and the number
      // decides against a guest, so no fee can be decided until it is written
      // (PRD §12 q1518).
      'reservation.fee_charge_rules',
      // P85c. The confidence at which a machine decides that what somebody
      // wrote does not count. `moderation.thresholds`' argument and
      // `trust.detector_thresholds`' — a negative judgement about a person's
      // words is a policy decision, and the `review.` block above has said
      // since P22 that this is the one review rule it would not default
      // (PRD §12 q620). Empty, every review stays recommended.
      'review.recommendation_thresholds',
      // P100d. Feature map §27 row 3 says "retention" for registration answers
      // and names no period; unset keeps every answer (PRD §12 q928).
      'rsvp.answer_retention_days',
      // P86a. Feature map §14 row 4 says "retention" and names no period, the
      // `event.comment_retention_days` argument again — and this one deletes
      // the evidence that somebody did or did not turn up. Unset keeps every
      // row and the sweep deletes nothing (PRD §12 q640).
      'rsvp.attendance_retention_days',
      // P80. Feature map §21 names a "Guaranteed program" and "guarantee rules"
      // and states no threshold; nobody is Guaranteed until they are written
      // (PRD §12 q524).
      'services.guarantee_rules',
      // TASK-323. How long a business has to ask for an invalid sponsored
      // lead's click back. No document states the days, and the number decides
      // whether somebody is credited, so nobody can ask until it is written
      // (PRD §12 q1516).
      'services.lead_credit_rules',
      'tax.default_rate_bps',
      // P86b. Feature map §14 row 5 names "Pricing min/max" as a Super Admin
      // control and states no bound. A number here refuses an organizer a price
      // somebody invented for them — `moderation.thresholds`' argument applied
      // to a rule that decides against the person setting it — so unset places
      // no bound and an operator adds one (PRD §12 q645).
      'ticket.price_limits',
      // TASK-244b · `TRN-11`. Who funds a prize is q1352's decision; PDD §21 gives
      // `tournament.prize_mode` no default, so no prize text shows until it is set.
      'tournament.prize_mode',
      // P85b. The two numbers that decide what an automated detector *does*.
      // Opening a case about somebody on a machine's say-so is the decision
      // CLAUDE.md forbids shipping as code, and with neither map set no text
      // is sent to a model at all.
      'trust.detector_flag_thresholds',
      'trust.detector_thresholds',
      // P102a. `RPS-8` says "earn or buy with coins" and names no amount; what
      // a game is worth is a product decision, and unset a game earns nothing
      // (PRD §12 q1014).
      'virtual_goods.earn_rules',
      // TASK-338. What a merchant voucher may be worth, how large a discount it
      // may carry and how long its promotional value lasts are the owner's to
      // set; unset, no offer can be written and nothing is sold (PRD §12 q1517).
      'voucher.rules',
    ]);
  });

  it('gives every other key a default, so the seed migration is complete', () => {
    const defaulted = CONFIG_KEYS.filter((definition) => definition.default !== undefined);
    expect(defaulted.length).toBe(CONFIG_KEYS.length - CONFIG_KEYS_WITHOUT_DEFAULT.length);
  });
});

describe('ConfigValueOf', () => {
  it('gives each key its own value type', () => {
    // Compile-time assertions: the file failing `tsc` is the test. This is what
    // "typed accessors for every key" means here — one mapped type instead of
    // seventy-odd hand-written methods that could drift from the catalogue.
    expectTypeOf<ConfigValueOf<'rps.best_of'>>().toEqualTypeOf<number>();
    expectTypeOf<ConfigValueOf<'date_event.require_match'>>().toEqualTypeOf<boolean>();
    expectTypeOf<ConfigValueOf<'costshare.pct_steps'>>().toEqualTypeOf<number[]>();
    expectTypeOf<ConfigValueOf<'rps.render_mode'>>().toEqualTypeOf<'3d' | '2d'>();
    expectTypeOf<ConfigValueOf<'site.logo_url'>>().toEqualTypeOf<string | null>();
    expectTypeOf<ConfigValueOf<'snooze.durations'>>().toEqualTypeOf<(number | null)[]>();
  });

  it('makes ConfigKey a closed union rather than string', () => {
    expectTypeOf<'rps.best_of'>().toExtend<ConfigKey>();
    expectTypeOf<string>().not.toExtend<ConfigKey>();
  });
});

describe('ConfigKeySchema', () => {
  it('accepts a catalogued key and rejects anything else', () => {
    expect(ConfigKeySchema.parse('rps.best_of')).toBe('rps.best_of');
    expect(ConfigKeySchema.safeParse('rps.best_of_seven').success).toBe(false);
  });
});

describe('parseConfigValue', () => {
  it('accepts a well-typed administrator value', () => {
    expect(parseConfigValue('rps.cycle_minutes', 45).success).toBe(true);
    expect(parseConfigValue('rps.render_mode', '2d').success).toBe(true);
  });

  it('rejects a value of the wrong type or outside the allowed set', () => {
    expect(parseConfigValue('rps.cycle_minutes', '45').success).toBe(false);
    expect(parseConfigValue('rps.cycle_minutes', 0).success).toBe(false);
    expect(parseConfigValue('rps.render_mode', 'vr').success).toBe(false);
  });

  it('rejects an even rps.best_of, which could not resolve a match', () => {
    expect(parseConfigValue('rps.best_of', 4).success).toBe(false);
    expect(parseConfigValue('rps.best_of', 5).success).toBe(true);
  });

  it('rejects any value for a key outside the catalogue', () => {
    expect(parseConfigValue('rps.allow_client_results', true).success).toBe(false);
  });
});
