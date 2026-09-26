import { describe, expect, it } from 'vitest';

import {
  AUDIENCE_RULE_DIMENSIONS,
  AudienceRuleSchema,
  DEFAULT_AUDIENCE_RULE,
  DEFAULT_DELAY_POLICY,
  DEFAULT_PREFERENCE,
  DELIVERY_OUTCOMES,
  DeepLinkTemplateSchema,
  DelayPolicySchema,
  DeliveryOutcomeSchema,
  FrequencyCapSchema,
  InboxItemSchema,
  LocaleSchema,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  NotificationPreferenceSchema,
  NotificationTemplateRecordSchema,
  SUPPRESSION_REASONS,
  TemplateAddressSchema,
  ThrottleRuleSchema,
} from '../src/notifications.js';

describe('channels and categories', () => {
  it('is exactly the four NOT-1 channels', () => {
    expect([...NOTIFICATION_CHANNELS]).toEqual(['email', 'sms', 'push', 'inbox']);
  });

  it('is exactly the six feature map §32 trigger families, and P90d’s opt-in marketing family', () => {
    expect([...NOTIFICATION_CATEGORIES]).toEqual([
      'account',
      'reviews_content',
      'business',
      'events',
      'dating',
      'new',
      'marketing',
    ]);
  });

  it('has no duplicates in either list', () => {
    expect(new Set(NOTIFICATION_CHANNELS).size).toBe(NOTIFICATION_CHANNELS.length);
    expect(new Set(NOTIFICATION_CATEGORIES).size).toBe(NOTIFICATION_CATEGORIES.length);
    expect(new Set(SUPPRESSION_REASONS).size).toBe(SUPPRESSION_REASONS.length);
    expect(new Set(DELIVERY_OUTCOMES).size).toBe(DELIVERY_OUTCOMES.length);
  });

  it('does not make voice a channel — it is an SMS fallback, not a preference', () => {
    expect(NOTIFICATION_CHANNELS as readonly string[]).not.toContain('voice');
  });
});

describe('LocaleSchema', () => {
  it.each(['en', 'en-GB', 'pt-BR', 'zh-Hans-CN'])('accepts %s', (tag) => {
    expect(LocaleSchema.parse(tag)).toBe(tag);
  });

  it.each(['e', 'english_gb', 'en_GB', '12', 'en-', ''])('rejects %s', (tag) => {
    expect(LocaleSchema.safeParse(tag).success).toBe(false);
  });

  it('trims before validating, so a copy-pasted tag still parses', () => {
    expect(LocaleSchema.parse('  en-GB  ')).toBe('en-GB');
  });
});

describe('DelayPolicySchema', () => {
  it('accepts the three feature map §32 kinds', () => {
    expect(DelayPolicySchema.parse({ kind: 'immediate' })).toEqual({ kind: 'immediate' });
    expect(DelayPolicySchema.parse({ kind: 'scheduled', delayMinutes: 60 })).toEqual({
      kind: 'scheduled',
      delayMinutes: 60,
    });
    expect(DelayPolicySchema.parse({ kind: 'batched', windowMinutes: 15 })).toEqual({
      kind: 'batched',
      windowMinutes: 15,
    });
  });

  it('refuses a field that belongs to another kind', () => {
    // The whole reason it is a union: a windowMinutes on an immediate template
    // is a number nothing reads.
    expect(DelayPolicySchema.safeParse({ kind: 'immediate', windowMinutes: 5 }).success).toBe(
      false,
    );
    expect(
      DelayPolicySchema.safeParse({ kind: 'scheduled', delayMinutes: 5, windowMinutes: 5 }).success,
    ).toBe(false);
  });

  it('refuses a missing or unknown kind', () => {
    expect(DelayPolicySchema.safeParse({}).success).toBe(false);
    expect(DelayPolicySchema.safeParse({ kind: 'eventually' }).success).toBe(false);
  });

  it('bounds the numbers', () => {
    expect(DelayPolicySchema.safeParse({ kind: 'scheduled', delayMinutes: 0 }).success).toBe(false);
    expect(DelayPolicySchema.safeParse({ kind: 'scheduled', delayMinutes: 43_201 }).success).toBe(
      false,
    );
    expect(DelayPolicySchema.safeParse({ kind: 'batched', windowMinutes: 1_441 }).success).toBe(
      false,
    );
    expect(DelayPolicySchema.safeParse({ kind: 'scheduled', delayMinutes: 1.5 }).success).toBe(
      false,
    );
  });

  it('defaults to immediate, frozen', () => {
    expect(DEFAULT_DELAY_POLICY).toEqual({ kind: 'immediate' });
    expect(Object.isFrozen(DEFAULT_DELAY_POLICY)).toBe(true);
  });
});

describe('ThrottleRuleSchema and FrequencyCapSchema', () => {
  it('accept null, meaning unlimited', () => {
    expect(ThrottleRuleSchema.parse(null)).toBeNull();
    expect(FrequencyCapSchema.parse(null)).toBeNull();
  });

  it('require both halves of the rule', () => {
    expect(ThrottleRuleSchema.safeParse({ maxPerWindow: 10 }).success).toBe(false);
    expect(FrequencyCapSchema.safeParse({ windowMinutes: 10 }).success).toBe(false);
  });

  it('reject zero and negative limits', () => {
    expect(ThrottleRuleSchema.safeParse({ maxPerWindow: 0, windowMinutes: 5 }).success).toBe(false);
    expect(FrequencyCapSchema.safeParse({ max: -1, windowMinutes: 5 }).success).toBe(false);
  });
});

describe('AudienceRuleSchema', () => {
  it('is empty by default and matches everyone the trigger named', () => {
    expect(AudienceRuleSchema.parse({})).toEqual({});
    expect(DEFAULT_AUDIENCE_RULE).toEqual({});
    expect(Object.isFrozen(DEFAULT_AUDIENCE_RULE)).toBe(true);
  });

  it('accepts the three dimensions', () => {
    expect(
      AudienceRuleSchema.parse({
        countries: ['US', 'CA'],
        locales: ['en', 'fr-CA'],
        userTypes: ['consumer'],
      }),
    ).toEqual({ countries: ['US', 'CA'], locales: ['en', 'fr-CA'], userTypes: ['consumer'] });
  });

  it('rejects an unknown dimension rather than storing a rule that constrains nothing', () => {
    expect(AudienceRuleSchema.safeParse({ contries: ['US'] }).success).toBe(false);
  });

  it('rejects an empty list, which would otherwise mean "match nothing" silently', () => {
    expect(AudienceRuleSchema.safeParse({ countries: [] }).success).toBe(false);
  });

  it('rejects a lower-case country code, matching CountryCodeSchema', () => {
    expect(AudienceRuleSchema.safeParse({ countries: ['us'] }).success).toBe(false);
  });

  it('names every dimension in AUDIENCE_RULE_DIMENSIONS', () => {
    const parsed = AudienceRuleSchema.parse({
      countries: ['US'],
      locales: ['en'],
      userTypes: ['business'],
    });
    expect([...AUDIENCE_RULE_DIMENSIONS].toSorted()).toEqual(Object.keys(parsed).toSorted());
  });
});

describe('DeepLinkTemplateSchema', () => {
  it.each([
    '/events/{{eventId}}',
    '/games/{{gameId}}/play',
    '/i/{{eventId}}',
    '/settings/notifications',
    '/gifts/{{giftId}}/redeem',
  ])('accepts the path %s', (path) => {
    expect(DeepLinkTemplateSchema.parse(path)).toBe(path);
  });

  it.each([
    'https://evil.example/steal',
    '//evil.example/steal',
    'jeiger://events/1',
    'events/1',
    '/events/../../admin',
    '/events/ 1',
    '/events/1#fragment',
    // A query string would let a template smuggle its own parameters onto an
    // origin the engine chose; the deep link is a path.
    '/events/1?next=https://evil.example',
    '',
  ])('rejects %s', (path) => {
    expect(DeepLinkTemplateSchema.safeParse(path).success).toBe(false);
  });
});

describe('NotificationTemplateRecordSchema', () => {
  const valid = {
    subject: 'Verify your email',
    body: 'Hello {{displayName}}',
    deepLinkTpl: '/settings/account',
    enabled: true,
    sender: null,
    delayPolicy: { kind: 'immediate' },
    audienceRule: {},
    frequencyCap: null,
    throttle: null,
  };

  it('accepts a complete record', () => {
    expect(NotificationTemplateRecordSchema.parse(valid)).toMatchObject({ enabled: true });
  });

  it('rejects an unknown column, so a typo cannot be stored and ignored', () => {
    expect(NotificationTemplateRecordSchema.safeParse({ ...valid, throtle: null }).success).toBe(
      false,
    );
  });

  it('allows an empty subject — SMS, push and inbox have none', () => {
    expect(NotificationTemplateRecordSchema.safeParse({ ...valid, subject: '' }).success).toBe(
      true,
    );
  });

  it('bounds the body', () => {
    expect(
      NotificationTemplateRecordSchema.safeParse({ ...valid, body: 'x'.repeat(64_001) }).success,
    ).toBe(false);
  });
});

describe('TemplateAddressSchema', () => {
  it('is the natural key of the table', () => {
    expect(
      TemplateAddressSchema.parse({ key: 'account.otp', channel: 'sms', locale: 'en' }),
    ).toEqual({ key: 'account.otp', channel: 'sms', locale: 'en' });
  });

  it('rejects a channel outside the four', () => {
    expect(
      TemplateAddressSchema.safeParse({ key: 'account.otp', channel: 'voice', locale: 'en' })
        .success,
    ).toBe(false);
  });
});

describe('preferences', () => {
  it('defaults every channel on and marketing off', () => {
    expect(DEFAULT_PREFERENCE).toEqual({
      email: true,
      sms: true,
      push: true,
      inbox: true,
      marketingOptIn: false,
    });
    expect(Object.isFrozen(DEFAULT_PREFERENCE)).toBe(true);
  });

  it('requires every toggle, so a partial write cannot leave one undefined', () => {
    expect(
      NotificationPreferenceSchema.safeParse({ category: 'dating', email: false }).success,
    ).toBe(false);
    expect(
      NotificationPreferenceSchema.safeParse({ category: 'dating', ...DEFAULT_PREFERENCE }).success,
    ).toBe(true);
  });
});

describe('DeliveryOutcomeSchema', () => {
  it('distinguishes every reason a message was not sent', () => {
    for (const outcome of [
      'suppressed',
      'throttled',
      'capped',
      'opted_out',
      'no_template',
      'no_address',
      'out_of_audience',
    ]) {
      expect(DeliveryOutcomeSchema.safeParse(outcome).success).toBe(true);
    }
  });

  it('rejects an outcome that is not in the closed set', () => {
    expect(DeliveryOutcomeSchema.safeParse('skipped').success).toBe(false);
  });
});

describe('InboxItemSchema', () => {
  it('carries both deep-link surfaces', () => {
    const item = InboxItemSchema.parse({
      id: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      templateKey: 'account.registration',
      category: 'account',
      title: 'Welcome',
      body: 'Welcome to JEIGER',
      linkWeb: 'https://jeiger.app/settings/account',
      linkApp: 'jeiger://settings/account',
      createdAt: '2026-09-07T10:00:00.000Z',
      readAt: null,
    });
    expect(item.linkApp).toMatch(/^jeiger:\/\//u);
    expect(item.linkWeb).toMatch(/^https:\/\//u);
  });

  it('rejects a naive timestamp', () => {
    expect(
      InboxItemSchema.safeParse({
        id: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
        templateKey: 'account.registration',
        category: 'account',
        title: 'Welcome',
        body: 'x',
        linkWeb: null,
        linkApp: null,
        createdAt: '2026-09-07 10:00:00',
        readAt: null,
      }).success,
    ).toBe(false);
  });
});
