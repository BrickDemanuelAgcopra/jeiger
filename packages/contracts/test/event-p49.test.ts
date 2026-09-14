/**
 * P49's wire contracts: the recurrence rule, the online provider whitelist and
 * link policy, and the calendar integration catalogue (`EVT-8`, `EVT-9`).
 */

import { describe, expect, it } from 'vitest';

import {
  CONFIG_KEYS,
  EVENT_INTEGRATION_PROVIDERS,
  googleCalendarEventIdFor,
  INTEGRATION_OAUTH_DEFAULTS,
  isOnlineLinkHidden,
  NOTIFICATION_TEMPLATES,
  ONLINE_PROVIDER_DEFAULTS,
  onlineProviderFor,
  OnlineProvidersSchema,
  RecurrenceRuleWriteSchema,
  toRruleString,
  toRruleUtc,
} from '../src/index.js';

const parse = (value: unknown) => RecurrenceRuleWriteSchema.parse(value);

describe('recurrence rules (EVT-8)', () => {
  it('builds the RRULE for each written frequency', () => {
    expect(toRruleString(parse({ frequency: 'daily' }))).toBe('FREQ=DAILY');
    expect(toRruleString(parse({ frequency: 'daily', interval: 2, count: 10 }))).toBe(
      'FREQ=DAILY;INTERVAL=2;COUNT=10',
    );
    expect(
      toRruleString(
        parse({ frequency: 'weekly', byWeekday: ['FR', 'MO'], until: '2027-01-01T00:00:00Z' }),
      ),
    ).toBe('FREQ=WEEKLY;BYDAY=MO,FR;UNTIL=20270101T000000Z');
    expect(toRruleString(parse({ frequency: 'monthly', byMonthDay: -1 }))).toBe(
      'FREQ=MONTHLY;BYMONTHDAY=-1',
    );
    expect(
      toRruleString(parse({ frequency: 'monthly', byWeekday: 'TU', weekdayPosition: 2, count: 6 })),
    ).toBe('FREQ=MONTHLY;BYDAY=2TU;COUNT=6');
  });

  it('passes a custom rule through without its prefix', () => {
    expect(
      toRruleString(parse({ frequency: 'custom', rrule: 'RRULE:FREQ=YEARLY;BYMONTH=5' })),
    ).toBe('FREQ=YEARLY;BYMONTH=5');
  });

  it('refuses contradictory or malformed rules', () => {
    const refused = [
      { frequency: 'daily', count: 3, until: '2027-01-01T00:00:00Z' },
      { frequency: 'daily', interval: 0 },
      { frequency: 'weekly', byWeekday: ['MO', 'MO'] },
      { frequency: 'monthly', byMonthDay: 3, byWeekday: 'MO', weekdayPosition: 1 },
      { frequency: 'monthly', byWeekday: 'MO' },
      { frequency: 'monthly', byMonthDay: 0 },
      { frequency: 'custom', rrule: 'FREQ=DAILY; COUNT=2' },
      { frequency: 'hourly' },
      { frequency: 'daily', extra: true },
    ];
    for (const value of refused) {
      expect(RecurrenceRuleWriteSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    }
  });

  it('writes UNTIL in RFC 5545 UTC form', () => {
    expect(toRruleUtc(new Date('2026-10-31T18:05:09.123Z'))).toBe('20261031T180509Z');
  });

  it('catalogues the max-repeats and horizon rules', () => {
    const keys = CONFIG_KEYS.map((definition) => definition.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'event.recurrence_max_occurrences',
        'event.recurrence_horizon_days',
        'event.recurrence_materialise_cron',
      ]),
    );
  });
});

describe('online events (EVT-8)', () => {
  it('matches a link to a whitelisted provider by host or subdomain', () => {
    expect(onlineProviderFor('https://us02web.zoom.us/j/123?pwd=x', ONLINE_PROVIDER_DEFAULTS)).toBe(
      'zoom',
    );
    expect(
      onlineProviderFor('https://meet.google.com/abc-defg-hij', ONLINE_PROVIDER_DEFAULTS),
    ).toBe('google_meet');
  });

  it('refuses a host that only looks like one, plain http, and credentials in the URL', () => {
    for (const url of [
      'https://zoom.us.evil.example/j/1',
      'https://evilzoom.us/j/1',
      'http://zoom.us/j/1',
      'https://user:pass@zoom.us/j/1',
      'not a url',
    ]) {
      expect(onlineProviderFor(url, ONLINE_PROVIDER_DEFAULTS), url).toBeUndefined();
    }
  });

  it('refuses a whitelist that lists a provider twice', () => {
    expect(
      OnlineProvidersSchema.safeParse([...ONLINE_PROVIDER_DEFAULTS, ONLINE_PROVIDER_DEFAULTS[0]])
        .success,
    ).toBe(false);
  });

  it('hides a link when the organizer does or when the platform rule always does', () => {
    expect(isOnlineLinkHidden('organizer_choice', false)).toBe(false);
    expect(isOnlineLinkHidden('organizer_choice', true)).toBe(true);
    expect(isOnlineLinkHidden('always_hidden', false)).toBe(true);
  });
});

describe('calendar integrations (EVT-9)', () => {
  it('ships every provider off, with https endpoints and no secret', () => {
    for (const provider of EVENT_INTEGRATION_PROVIDERS) {
      const settings = INTEGRATION_OAUTH_DEFAULTS[provider];
      expect(settings.enabled).toBe(false);
      expect(settings.clientId).toBe('');
      for (const url of [settings.authorizationUrl, settings.tokenUrl, settings.apiBaseUrl]) {
        expect(url.startsWith('https://')).toBe(true);
      }
      expect(JSON.stringify(settings).toLowerCase()).not.toContain('secret');
    }
  });

  it('derives a Google event id inside base32hex, 5 to 1024 characters, stable per event', () => {
    const id = googleCalendarEventIdFor('3F2504E0-4F89-41D3-9A0C-0305E82C3301');
    expect(id).toMatch(/^[a-v0-9]{5,1024}$/u);
    expect(id).toBe(googleCalendarEventIdFor('3f2504e0-4f89-41d3-9a0c-0305e82c3301'));
  });

  it('implements the saved-event update template (q265)', () => {
    const template = NOTIFICATION_TEMPLATES.find(
      (entry) => entry.key === 'events.saved_event_updated',
    );
    expect(template?.placeholder).toBe(false);
    expect(template?.variables).toEqual(['eventTitle', 'startsAt', 'eventUrl', 'cancelled']);
  });
});
