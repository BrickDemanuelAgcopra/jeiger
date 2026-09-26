import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PREFERENCE,
  MARKETING_CAMPAIGN_CHANNELS,
  MarketingAudienceSchema,
  MarketingCampaignRequestSchema,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  isOptInCategory,
  marketingAudienceQuery,
  marketingCampaignFieldErrorsOf,
  marketingCampaignRefusalOf,
  marketingCampaignThrottleOf,
  marketingFanoutKey,
  notificationFamilyChannels,
  templatesInCategory,
  notificationPreferenceAllows,
  notificationTemplate,
} from '../src/index.js';

/**
 * P90d · PRD §12 q731, decided 2026-09-26: marketing is explicit opt-in
 * everywhere. The consent rule is swept over every family, channel and
 * combination of toggles against a reference written out case by case.
 */

const TOGGLES = [true, false] as const;

describe('notificationPreferenceAllows', () => {
  it('matches the written rule for every family, channel, consent and toggle', () => {
    for (const category of NOTIFICATION_CATEGORIES) {
      for (const channel of NOTIFICATION_CHANNELS) {
        for (const on of TOGGLES) {
          for (const consent of TOGGLES) {
            for (const transactional of TOGGLES) {
              const preference = { ...DEFAULT_PREFERENCE, [channel]: on, marketingOptIn: consent };
              const expected = transactional ? true : category === 'marketing' ? consent && on : on;
              expect(
                notificationPreferenceAllows(preference, channel, { category, transactional }),
                `${category}/${channel} on=${String(on)} consent=${String(consent)} tx=${String(transactional)}`,
              ).toBe(expected);
            }
          }
        }
      }
    }
  });

  it('sends a fresh account nothing from the marketing family, on any channel', () => {
    for (const channel of NOTIFICATION_CHANNELS) {
      expect(
        notificationPreferenceAllows(DEFAULT_PREFERENCE, channel, {
          category: 'marketing',
          transactional: false,
        }),
      ).toBe(false);
    }
  });

  it('makes marketing, and only marketing, opt-in', () => {
    expect(NOTIFICATION_CATEGORIES.filter((category) => isOptInCategory(category))).toEqual([
      'marketing',
    ]);
  });
});

describe('the campaign template', () => {
  it('is the marketing family, never transactional, with the campaign channels and no SMS', () => {
    const template = notificationTemplate('marketing.campaign');
    expect(template?.category).toBe('marketing');
    expect(template?.transactional).toBe(false);
    expect(template?.channels).toEqual([...MARKETING_CAMPAIGN_CHANNELS]);
    expect(template?.channels).not.toContain('sms');
  });
});

describe('campaign requests', () => {
  const valid = {
    title: 'Spring in the city',
    body: 'Forty new places opened this month.',
    channels: ['email', 'push'],
    audience: { kind: 'country', country: 'GB' },
  };

  it('accepts a country or a city, and nothing else', () => {
    expect(MarketingCampaignRequestSchema.safeParse(valid).success).toBe(true);
    expect(
      MarketingAudienceSchema.safeParse({
        kind: 'city',
        locationId: '6f1c1f7e-6a3b-4a1a-9d2b-2b1a1f0e9c11',
      }).success,
    ).toBe(true);
    expect(MarketingAudienceSchema.safeParse({ kind: 'everyone' }).success).toBe(false);
    expect(MarketingAudienceSchema.safeParse({ kind: 'country', country: 'gb' }).success).toBe(
      false,
    );
    // A list of people is not an audience: the console never names anybody.
    expect(
      MarketingAudienceSchema.safeParse({ kind: 'country', country: 'GB', userIds: [] }).success,
    ).toBe(false);
  });

  it('refuses SMS, a repeated channel, no channel and an empty title', () => {
    for (const channels of [['sms'], ['email', 'email'], []]) {
      expect(MarketingCampaignRequestSchema.safeParse({ ...valid, channels }).success).toBe(false);
    }
    expect(MarketingCampaignRequestSchema.safeParse({ ...valid, title: '   ' }).success).toBe(
      false,
    );
  });

  it('keys each fan-out page apart, and the same page the same', () => {
    expect(marketingFanoutKey('c1', 0)).toBe(marketingFanoutKey('c1', 0));
    expect(marketingFanoutKey('c1', 0)).not.toBe(marketingFanoutKey('c1', 1));
  });
});

/** P90e · what a console reads out of a refused send. */
describe('marketing campaign refusals', () => {
  const throttle = {
    reason: 'throttled',
    scope: 'place',
    resetsAt: '2026-09-26T12:00:00.000Z',
    max: 1,
    windowHours: 24,
    message: 'This place has already had 1 campaign in 24 hours.',
  };

  it('reads each refusal the API writes, and nothing it does not', () => {
    expect(marketingCampaignRefusalOf(403, { reason: 'flag' })).toBe('flag');
    // A 403 that is not the switch is the operator's permission, never the flag.
    expect(marketingCampaignRefusalOf(403, undefined)).toBe('forbidden');
    expect(marketingCampaignRefusalOf(403, { reason: 'quota' })).toBe('forbidden');
    expect(marketingCampaignRefusalOf(422, { reason: 'empty_audience' })).toBe('empty_audience');
    expect(marketingCampaignRefusalOf(422, { reason: 'invalid', fieldErrors: [] })).toBe('invalid');
    expect(marketingCampaignRefusalOf(400, undefined)).toBe('invalid');
    expect(marketingCampaignRefusalOf(429, throttle)).toBe('throttled');
    // The global throttle's 429 carries no place window: not a campaign wait.
    expect(marketingCampaignRefusalOf(429, { reason: 'rate_limited' })).toBe('other');
    expect(marketingCampaignRefusalOf(500, undefined)).toBe('other');
  });

  it('reads the place window and refuses a broadcast-shaped one', () => {
    expect(marketingCampaignThrottleOf(throttle)).toMatchObject({ scope: 'place', max: 1 });
    expect(marketingCampaignThrottleOf({ ...throttle, scope: 'sender' })).toBeUndefined();
    expect(marketingCampaignThrottleOf(undefined)).toBeUndefined();
  });

  it('binds a field error to the request path the API named', () => {
    expect(
      marketingCampaignFieldErrorsOf({
        fieldErrors: [{ field: 'audience', code: 'unknown_place', message: 'No such city.' }],
      }),
    ).toEqual([{ path: 'audience', code: 'unknown_place', message: 'No such city.' }]);
  });

  it('builds the audience query for either kind', () => {
    expect(marketingAudienceQuery({ kind: 'country', country: 'GB' })).toBe(
      '?kind=country&country=GB',
    );
    const locationId = '0b8f6a4e-3c1d-4e2f-9a8b-7c6d5e4f3a2b';
    expect(marketingAudienceQuery({ kind: 'city', locationId })).toBe(
      `?kind=city&locationId=${locationId}`,
    );
  });
});

/** P90e · a preference screen draws only the channels a family can be sent on. */
describe('notificationFamilyChannels', () => {
  it.each(NOTIFICATION_CATEGORIES)('%s: exactly the channels its templates use', (category) => {
    const used = new Set(templatesInCategory(category).flatMap((t) => t.channels));
    expect(notificationFamilyChannels(category)).toEqual(
      NOTIFICATION_CHANNELS.filter((channel) => used.has(channel)),
    );
  });

  it('offers no SMS switch under the marketing consent', () => {
    expect(notificationFamilyChannels('marketing')).toEqual(['email', 'push', 'inbox']);
  });
});
