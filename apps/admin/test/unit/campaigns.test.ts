/**
 * Notifications ▸ Campaigns' email and push composer (P90e · TASK-090e;
 * ADR-117; PRD §12 q740–q742).
 *
 * - A place is one select value and nothing else reaches the API as one.
 * - The Idempotency-Key's fingerprint moves with the message and nothing else.
 * - Every refusal the API writes gets a sentence of its own that says whether
 *   anything was sent, swept by building the API's own answer per refusal.
 * - Who may read and who may send is read off the shipped RBAC catalogue.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import {
  INTERNAL_ROLE_KEYS,
  MARKETING_CAMPAIGN_STATUSES,
  READ_ONLY_PERMISSIONS,
  permissionDefinition,
  permissionsForRoles,
} from '@jeiger/contracts';

import {
  CAMPAIGNS_READ,
  CAMPAIGNS_SEND,
  CAMPAIGN_FIELDS,
  STATUS_LABELS,
  audienceOfChoice,
  campaignFingerprint,
  campaignRefusalMessage,
  cityChoice,
  controlOfPath,
  countryChoice,
  placeLabel,
  readCampaignForm,
  toCampaignOutcome,
  waitWords,
} from '@/lib/campaigns';

const CITY = '0b8f6a4e-3c1d-4e2f-9a8b-7c6d5e4f3a2b';
const NOW = new Date('2026-09-26T10:00:00.000Z');

describe('places', () => {
  it('turns a select value into the request audience', () => {
    expect(audienceOfChoice(countryChoice('GB'))).toEqual({ kind: 'country', country: 'GB' });
    expect(audienceOfChoice(cityChoice(CITY))).toEqual({ kind: 'city', locationId: CITY });
  });

  it.each([
    '',
    'GB',
    'country:',
    'country:gb-x',
    'city:not-a-uuid',
    `region:${CITY}`,
    null,
    undefined,
  ])('refuses %j', (value) => {
    expect(audienceOfChoice(value)).toBeUndefined();
  });

  it('labels a place by kind and country', () => {
    expect(placeLabel({ kind: 'country', locationId: CITY, country: 'GB', name: 'UK' })).toBe(
      'UK (country)',
    );
    expect(placeLabel({ kind: 'city', locationId: CITY, country: 'PT', name: 'Lisbon' })).toBe(
      'Lisbon (city, PT)',
    );
    expect(placeLabel({ kind: 'city', locationId: CITY, country: null, name: 'Lisbon' })).toBe(
      'Lisbon (city)',
    );
  });
});

describe('the form', () => {
  it('reads every control the composer writes', () => {
    const form = new FormData();
    form.set(CAMPAIGN_FIELDS.title, 'Autumn');
    form.set(CAMPAIGN_FIELDS.body, 'Hello');
    form.append(CAMPAIGN_FIELDS.channels, 'email');
    form.append(CAMPAIGN_FIELDS.channels, 'push');
    form.set(CAMPAIGN_FIELDS.place, countryChoice('GB'));
    form.set(CAMPAIGN_FIELDS.idempotencyKey, 'campaign:abc12345');
    expect(readCampaignForm(form)).toEqual({
      title: 'Autumn',
      body: 'Hello',
      channels: ['email', 'push'],
      place: 'country:GB',
      idempotencyKey: 'campaign:abc12345',
    });
  });

  it('keeps the key for the same message and replaces it for another', () => {
    const base = { title: 'A', body: 'B', channels: ['email', 'push'], place: 'country:GB' };
    const same = campaignFingerprint(base);
    // Ticking the same channels in another order is the same message.
    expect(campaignFingerprint({ ...base, channels: ['push', 'email'] })).toBe(same);
    for (const change of [
      { title: 'A!' },
      { body: 'B!' },
      { channels: ['email'] },
      { place: cityChoice(CITY) },
    ]) {
      expect(campaignFingerprint({ ...base, ...change })).not.toBe(same);
    }
  });

  it('binds the API paths to the controls that hold them', () => {
    expect(controlOfPath('audience')).toBe(CAMPAIGN_FIELDS.place);
    expect(controlOfPath('audience.locationId')).toBe(CAMPAIGN_FIELDS.place);
    expect(controlOfPath('channels.1')).toBe(CAMPAIGN_FIELDS.channels);
    expect(controlOfPath('title')).toBe(CAMPAIGN_FIELDS.title);
    expect(controlOfPath('body')).toBe(CAMPAIGN_FIELDS.body);
  });
});

describe('refusals', () => {
  const throttle = {
    reason: 'throttled',
    scope: 'place',
    resetsAt: '2026-09-27T09:00:00.000Z',
    max: 1,
    windowHours: 24,
  };

  /** The API's own answer per refusal, as `translateCampaignError` writes it. */
  const answers: readonly [string, number, Record<string, unknown> | undefined, RegExp][] = [
    ['flag', 403, { reason: 'flag' }, /switched off.*marketing_campaigns/u],
    ['empty_audience', 422, { reason: 'empty_audience' }, /Nobody in this place/u],
    ['throttled', 429, throttle, /1 campaign in 24 hours.*23 hours\./u],
    ['invalid', 422, { reason: 'invalid', fieldErrors: [] }, /could not be sent as written/u],
    ['forbidden', 403, undefined, /permission\.campaign\.send/u],
    ['other', 500, undefined, /\(500\).*at most once/u],
  ];

  it.each(answers)('%s has a sentence of its own', (_name, status, details, pattern) => {
    const message = campaignRefusalMessage(status, details, 'The API’s words.', NOW);
    expect(message).toMatch(pattern);
    // Every sentence says what happened to the message.
    expect(message).toMatch(/Nothing was sent|at most once/u);
  });

  it('gives each refusal a different sentence', () => {
    const sentences = answers.map(([, status, details]) =>
      campaignRefusalMessage(status, details, 'x', NOW),
    );
    expect(new Set(sentences).size).toBe(answers.length);
  });

  it('words a wait by the units that are not zero', () => {
    expect(waitWords(new Date('2026-09-26T13:20:00.000Z'), NOW)).toBe('3 hours 20 minutes');
    expect(waitWords(new Date('2026-09-27T10:00:00.000Z'), NOW)).toBe('24 hours');
    expect(waitWords(new Date('2026-09-26T10:01:00.000Z'), NOW)).toBe('1 minute');
    expect(waitWords(new Date('2026-09-26T09:00:00.000Z'), NOW)).toBe('a moment');
  });
});

describe('outcome and labels', () => {
  it('reads only the closed outcome the send redirects with', () => {
    expect(toCampaignOutcome('sent')).toBe('sent');
    expect(toCampaignOutcome('<script>')).toBeUndefined();
    expect(toCampaignOutcome(['sent'])).toBeUndefined();
  });

  it('labels every campaign status', () => {
    expect(Object.keys(STATUS_LABELS).toSorted()).toEqual(
      [...MARKETING_CAMPAIGN_STATUSES].toSorted(),
    );
  });
});

describe('who may read and who may send', () => {
  it('reads with a non-mutating permission the Read-only Auditor holds', () => {
    expect(READ_ONLY_PERMISSIONS).toContain(CAMPAIGNS_READ);
    expect(permissionsForRoles(['readonly_auditor'])).toContain(CAMPAIGNS_READ);
  });

  it('sends with a mutating permission no role but the Super Admin holds (q741)', () => {
    expect(permissionDefinition(CAMPAIGNS_SEND)?.mutating).toBe(true);
    const holders = INTERNAL_ROLE_KEYS.filter((role) =>
      permissionsForRoles([role]).includes(CAMPAIGNS_SEND),
    );
    expect(holders).toEqual(['super_admin']);
  });

  it('asks what the API routes ask', () => {
    const controller = readFileSync(
      join(
        process.cwd(),
        '..',
        'api',
        'src',
        'modules',
        'notification',
        'campaigns',
        'campaigns.controller.ts',
      ),
      'utf8',
    );
    expect(controller).toContain(`@RequiresPermission('${CAMPAIGNS_READ}')`);
    expect(controller).toContain(`@RequiresPermission('${CAMPAIGNS_SEND}')`);
  });
});
