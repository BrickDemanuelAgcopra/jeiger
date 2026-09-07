/**
 * The pure halves of the PDD §12 pipeline: audience, deep links, delay and
 * address derivation.
 *
 * All four are functions of their inputs and nothing else, which is the reason
 * they are files of their own — the rules they carry are the ones most likely to
 * be wrong in a way a happy-path integration test would never reveal, and
 * asserting them here costs no containers.
 */

import Handlebars from 'handlebars';
import { describe, expect, it } from 'vitest';

import {
  addressFor,
  addressHash,
  normaliseEmail,
  normalisePhone,
  recipientKey,
} from '../../../src/modules/notification/address.js';
import {
  localeMatches,
  matchesAudience,
} from '../../../src/modules/notification/pipeline/audience.js';
import {
  buildDeepLinks,
  InvalidDeepLinkError,
} from '../../../src/modules/notification/pipeline/deep-links.js';
import {
  batchedJobId,
  planDelay,
  windowStart,
} from '../../../src/modules/notification/pipeline/delay-policy.js';
import { buildRenderValues } from '../../../src/modules/notification/pipeline/render-context.js';

describe('matchesAudience', () => {
  const recipient = { country: 'CA', locale: 'fr-CA', userType: 'consumer' } as const;

  it('matches everyone when the rule is empty', () => {
    expect(matchesAudience({}, {})).toBe(true);
    expect(matchesAudience({}, recipient)).toBe(true);
  });

  it('ANDs across dimensions', () => {
    expect(matchesAudience({ countries: ['CA'], userTypes: ['consumer'] }, recipient)).toBe(true);
    expect(matchesAudience({ countries: ['CA'], userTypes: ['business'] }, recipient)).toBe(false);
  });

  it('ORs within one dimension', () => {
    expect(matchesAudience({ countries: ['US', 'CA'] }, recipient)).toBe(true);
    expect(matchesAudience({ countries: ['US', 'GB'] }, recipient)).toBe(false);
  });

  it('fails a dimension the recipient cannot answer', () => {
    // The consequential rule: a template gated to CA must not reach a recipient
    // whose country is unknown, which is most invited non-users.
    expect(matchesAudience({ countries: ['CA'] }, { locale: 'fr-CA' })).toBe(false);
    expect(matchesAudience({ locales: ['en'] }, { country: 'CA' })).toBe(false);
    expect(matchesAudience({ userTypes: ['consumer'] }, { country: 'CA' })).toBe(false);
  });

  it('compares country codes exactly', () => {
    // Not case-insensitively: the schema fixes the case on the way in, and a
    // "close enough" match on a legal boundary is not a kindness.
    expect(matchesAudience({ countries: ['CA'] }, { country: 'ca' })).toBe(false);
  });
});

describe('localeMatches', () => {
  it('matches a language rule against a regional locale', () => {
    expect(localeMatches('en', 'en-GB')).toBe(true);
    expect(localeMatches('en', 'en')).toBe(true);
  });

  it('does not match a regional rule against a bare language', () => {
    // An administrator who wrote `en-GB` meant `en-GB`.
    expect(localeMatches('en-GB', 'en')).toBe(false);
    expect(localeMatches('en-GB', 'en-US')).toBe(false);
  });

  it('is case-insensitive, because BCP-47 tags are', () => {
    expect(localeMatches('EN', 'en-gb')).toBe(true);
  });

  it('does not match a language that merely starts with the same letters', () => {
    expect(localeMatches('en', 'enm')).toBe(false);
  });

  it('is used by matchesAudience for the locales dimension', () => {
    expect(matchesAudience({ locales: ['en'] }, { locale: 'en-GB' })).toBe(true);
    expect(matchesAudience({ locales: ['fr'] }, { locale: 'en-GB' })).toBe(false);
  });
});

describe('buildDeepLinks', () => {
  it('builds both surfaces from one path', () => {
    expect(buildDeepLinks('/events/42', 'jeiger', 'https://jeiger.app')).toEqual({
      web: 'https://jeiger.app/events/42',
      app: 'jeiger://events/42',
    });
  });

  it('does not double the slash after the scheme', () => {
    // `jeiger:///events/42` is a URL whose authority is empty; the mobile router
    // and the universal-link association file both expect `jeiger://events/42`.
    expect(buildDeepLinks('/events/42', 'jeiger', 'https://jeiger.app').app).not.toContain(':///');
  });

  it('tolerates a trailing slash on the configured origin', () => {
    expect(buildDeepLinks('/x', 'jeiger', 'https://jeiger.app///').web).toBe(
      'https://jeiger.app/x',
    );
  });

  it('refuses a rendered path that escaped the allow-list', () => {
    // The case that matters: the *template* was `/events/{{id}}` and passed
    // validation; the variable is what carried the traversal.
    expect(() => buildDeepLinks('/events/../../admin', 'jeiger', 'https://jeiger.app')).toThrow(
      InvalidDeepLinkError,
    );
    expect(() => buildDeepLinks('//evil.example/', 'jeiger', 'https://jeiger.app')).toThrow(
      InvalidDeepLinkError,
    );
    expect(() => buildDeepLinks('https://evil.example', 'jeiger', 'https://jeiger.app')).toThrow(
      InvalidDeepLinkError,
    );
  });

  it('honours a brand’s own scheme and origin', () => {
    expect(buildDeepLinks('/x', 'acme', 'https://acme.example')).toEqual({
      web: 'https://acme.example/x',
      app: 'acme://x',
    });
  });
});

describe('planDelay', () => {
  const parts = { templateKey: 'dating.new_like', channel: 'push', recipientKey: 'u1' };
  const now = Date.UTC(2026, 8, 7, 10, 37, 30);

  it('sends an immediate template now, with no job id of its own', () => {
    expect(planDelay({ kind: 'immediate' }, parts, now)).toEqual({ delayMs: 0, jobId: undefined });
  });

  it('delays a scheduled template by its stated minutes', () => {
    expect(planDelay({ kind: 'scheduled', delayMinutes: 60 }, parts, now)).toEqual({
      delayMs: 3_600_000,
      jobId: undefined,
    });
  });

  it('fires a batched template at the end of an epoch-aligned window', () => {
    const plan = planDelay({ kind: 'batched', windowMinutes: 15 }, parts, now);
    // 10:37:30 falls in the 10:30–10:45 window, so 7m30s remain.
    expect(plan.delayMs).toBe(7 * 60_000 + 30_000);
    expect(plan.jobId).toBe(batchedJobId(parts, windowStart(now, 15)));
  });

  it('gives every trigger in one window the same job id, which is what coalesces them', () => {
    const first = planDelay({ kind: 'batched', windowMinutes: 60 }, parts, now);
    const second = planDelay({ kind: 'batched', windowMinutes: 60 }, parts, now + 120_000);
    expect(second.jobId).toBe(first.jobId);
    // …and fires them both at the same instant, so the delays differ.
    expect(second.delayMs).toBe(first.delayMs - 120_000);
  });

  it('gives two recipients in one window different job ids', () => {
    const a = planDelay({ kind: 'batched', windowMinutes: 60 }, parts, now);
    const b = planDelay(
      { kind: 'batched', windowMinutes: 60 },
      { ...parts, recipientKey: 'u2' },
      now,
    );
    expect(a.jobId).not.toBe(b.jobId);
  });

  it('starts a new window at the boundary', () => {
    const beforeBoundary = windowStart(Date.UTC(2026, 8, 7, 10, 59, 59), 60);
    const afterBoundary = windowStart(Date.UTC(2026, 8, 7, 11, 0, 0), 60);
    expect(afterBoundary - beforeBoundary).toBe(3_600_000);
  });

  it('never produces a negative delay when the clock moves backwards', () => {
    const start = windowStart(now, 15);
    // A time already past the end of its own window — what an NTP step looks like.
    const plan = planDelay({ kind: 'batched', windowMinutes: 15 }, parts, start + 20 * 60_000);
    expect(plan.delayMs).toBeGreaterThanOrEqual(0);
  });
});

describe('address derivation', () => {
  it('lower-cases and trims an email and nothing else', () => {
    expect(normaliseEmail('  Ada.Lovelace+jeiger@Example.ORG ')).toBe(
      'ada.lovelace+jeiger@example.org',
    );
  });

  it('keeps a +tag and the dots — those are Gmail’s rules, not SMTP’s', () => {
    // Stripping them would merge two addresses that are two different people at
    // most providers, and silently suppress one of them.
    expect(normaliseEmail('a.b@example.org')).not.toBe(normaliseEmail('ab@example.org'));
    expect(normaliseEmail('a+x@example.org')).not.toBe(normaliseEmail('a@example.org'));
  });

  it('reduces a phone number to E.164', () => {
    expect(normalisePhone(' +1 (415) 555-0123 ')).toBe('+14155550123');
    expect(normalisePhone('020 7946 0958')).toBe('02079460958');
  });

  it('hashes to lower-case hex, and hashes equal addresses equally', () => {
    const hash = addressHash('email', 'Ada@Example.org');
    expect(hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(addressHash('email', ' ada@example.org ')).toBe(hash);
  });

  it('hashes the same string differently per channel only when normalisation differs', () => {
    // The channel selects the normalisation, not a salt: `sms` strips the
    // punctuation an `email` keeps.
    expect(addressHash('sms', '+1 415 555 0123')).toBe(addressHash('sms', '+14155550123'));
    expect(addressHash('email', 'A@b.c')).toBe(addressHash('email', 'a@b.c'));
  });

  it('prefers a user id as the recipient key', () => {
    expect(recipientKey({ userId: 'u1', email: 'a@b.c' })).toBe('u1');
  });

  it('falls back to a hashed address for a recipient with no account', () => {
    const key = recipientKey({ email: 'a@b.c' });
    expect(key).toBe(`addr:${addressHash('email', 'a@b.c')}`);
    expect(key).not.toContain('a@b.c');
  });

  it('falls back to the phone number when there is no email', () => {
    expect(recipientKey({ phone: '+14155550123' })).toBe(
      `addr:${addressHash('sms', '+14155550123')}`,
    );
  });

  it('never produces an empty key, which Cassandra would reject as a partition', () => {
    expect(recipientKey({})).toBe('addr:unknown');
    expect(recipientKey({ userId: '', email: '' })).toBe('addr:unknown');
  });

  it('picks the right destination per channel', () => {
    const recipient = {
      userId: 'u1',
      email: 'a@b.c',
      phone: '+1',
      pushTokens: ['t1', 't2'],
    };
    expect(addressFor('email', recipient)).toBe('a@b.c');
    expect(addressFor('sms', recipient)).toBe('+1');
    expect(addressFor('push', recipient)).toBe('t1');
    expect(addressFor('inbox', recipient)).toBe('u1');
    expect(addressFor('push', { userId: 'u1' })).toBeUndefined();
  });
});

describe('buildRenderValues', () => {
  const engine = {
    siteName: 'JEIGER',
    deepLink: 'https://jeiger.app/x',
    deepLinkApp: 'jeiger://x',
    unsubscribeUrl: '',
    displayName: 'there',
    subject: '',
  };

  it('supplies the engine values a template can use without a trigger passing them', () => {
    const values = buildRenderValues(undefined, engine, {});
    expect(values['siteName']).toBe('JEIGER');
    expect(String(values['deepLink'])).toBe('https://jeiger.app/x');
  });

  it('marks the three URLs safe, so `=` survives into a plain-text body', () => {
    // Handlebars would escape `=` to `&#x3D;`, which an HTML parser decodes
    // again but an SMS, an email's text alternative and the `List-Unsubscribe`
    // header do not.
    const values = buildRenderValues(undefined, engine, {});
    for (const key of ['deepLink', 'deepLinkApp', 'unsubscribeUrl']) {
      expect(values[key]).toBeInstanceOf(Handlebars.SafeString);
    }
    // A caller's own value is never wrapped.
    expect(buildRenderValues({ name: '<b>' }, engine, {})['name']).toBe('<b>');
  });

  it('prefers the recipient’s own name over the anonymous fallback', () => {
    expect(buildRenderValues(undefined, engine, { displayName: 'Ada' })['displayName']).toBe('Ada');
    expect(buildRenderValues(undefined, engine, {})['displayName']).toBe('there');
  });

  it('lets a caller override an engine value deliberately', () => {
    // The merge order matters: a caller shadowing `siteName` is a decision, an
    // engine value silently replacing a caller's is a bug nobody can see.
    expect(buildRenderValues({ siteName: 'ACME' }, engine, {})['siteName']).toBe('ACME');
  });
});
