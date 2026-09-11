/**
 * The PII scrubber — `AI-1` (P27 · TASK-027).
 *
 * TASK-027's fourth acceptance criterion, **"PII scrub test"**. The scrubber is
 * the guardrail that runs on the one boundary where JEIGER's text leaves
 * JEIGER's control, so what it does and — just as importantly — what it
 * *refuses* to do are both asserted here.
 *
 * Two properties carry most of the weight:
 *
 * - **it returns counts, never captures.** A scrubber that handed back what it
 *   found would recreate the archive it exists to prevent, and the whole reason
 *   this platform's AI call log is metadata-only is that it never holds the
 *   text.
 * - **a false positive is worse than a miss on the numeric detectors.** An
 *   order number mangled into `[CARD]` is a scrubber an operator switches off
 *   entirely, and then nothing is scrubbed at all — so the false-positive cases
 *   are tested as carefully as the true ones.
 */

import { describe, expect, it } from 'vitest';

import {
  PII_KINDS,
  PII_PLACEHOLDER,
  passesLuhn,
  scrubPii,
  totalRedactions,
} from '../src/pii.js';

describe('email addresses', () => {
  it('removes one and counts it', () => {
    const result = scrubPii('Write to alice.smith+jeiger@example.co.uk about it.');
    expect(result.text).toBe('Write to [EMAIL] about it.');
    expect(result.redactions).toEqual({ email: 1 });
    expect(result.scrubbed).toBe(true);
  });

  it('counts several without saying what they were', () => {
    const result = scrubPii('a@b.com and c@d.org');
    expect(result.redactions).toEqual({ email: 2 });
    // The point of the whole design: nothing in the result names the addresses.
    expect(JSON.stringify(result)).not.toContain('a@b.com');
  });

  it('leaves a trailing dot as punctuation rather than part of the address', () => {
    expect(scrubPii('Mail bob@example.com.').text).toBe('Mail [EMAIL].');
  });

  it('does not treat an @-mention as an address', () => {
    const result = scrubPii('Thanks @alice for the review');
    expect(result.scrubbed).toBe(false);
  });
});

describe('phone numbers', () => {
  it('removes an E.164 number', () => {
    expect(scrubPii('Call +1 415 555 0132 today').text).toBe('Call [PHONE] today');
  });

  it('removes the shapes people actually write', () => {
    for (const written of ['(020) 7946 0958', '415-555-0132', '+44 20 7946 0958']) {
      expect(scrubPii(`ring ${written} now`).redactions.phone, written).toBe(1);
    }
  });

  it('does not claim a bare run of digits', () => {
    // An order id, a timestamp, a postcode. A number with no separator and no
    // `+` is not a phone number.
    const result = scrubPii('order 483920114 shipped');
    expect(result.scrubbed).toBe(false);
  });

  it('does not claim a short numeric range', () => {
    expect(scrubPii('rated 4.5 out of 5').redactions.phone).toBeUndefined();
  });
});

describe('payment cards', () => {
  it('removes a Luhn-valid number, separated or not', () => {
    // The canonical Visa test number.
    expect(scrubPii('card 4111111111111111 on file').text).toBe('card [CARD] on file');
    expect(scrubPii('card 4111-1111-1111-1111 on file').text).toBe('card [CARD] on file');
  });

  it('leaves a long number that fails Luhn alone', () => {
    // Rule 3: a sixteen-digit order reference is not a card, and mangling one
    // is how a scrubber gets switched off.
    const result = scrubPii('reference 1234567812345678 attached');
    expect(result.redactions.card).toBeUndefined();
  });

  it('claims a separated card before the phone detector can', () => {
    // Order matters: a hyphenated card also looks like a long phone number, and
    // the more specific claim should win.
    const result = scrubPii('4111-1111-1111-1111');
    expect(result.redactions).toEqual({ card: 1 });
  });

  it('checks Luhn the way the schemes do', () => {
    expect(passesLuhn('4111111111111111')).toBe(true);
    expect(passesLuhn('4111111111111112')).toBe(false);
    expect(passesLuhn('not digits')).toBe(false);
  });
});

describe('IP addresses', () => {
  it('removes a valid IPv4', () => {
    expect(scrubPii('from 192.168.1.24 at noon').text).toBe('from [IP] at noon');
  });

  it('leaves four dotted numbers that are not an address', () => {
    // Every octet has to be in range, or a version string becomes an [IP].
    expect(scrubPii('build 1.2.3.400').scrubbed).toBe(false);
    expect(scrubPii('version 4.6.1.2026').scrubbed).toBe(false);
  });

  it('removes an IPv6 address, compressed or full', () => {
    // The first regex written here matched a compressed address as *two*
    // addresses — the `::` elision split it in half — which is why the real
    // check is a function rather than a pattern.
    expect(scrubPii('peer 2001:db8:85a3::8a2e:370:7334 connected').redactions).toEqual({ ip: 1 });
    expect(
      scrubPii('peer 2001:0db8:85a3:0000:0000:8a2e:0370:7334 here').redactions,
    ).toEqual({ ip: 1 });
    expect(scrubPii('bound to fe80::1 now').redactions).toEqual({ ip: 1 });
  });

  it('leaves a namespaced identifier, a MAC address and a timestamp alone', () => {
    // `std::vector` is the case the word-boundary guards exist for; a MAC has
    // six groups and no elision; a clock time has three.
    expect(scrubPii('see std::vector for details').scrubbed).toBe(false);
    expect(scrubPii('device 00:1A:2B:3C:4D:5E joined').scrubbed).toBe(false);
    expect(scrubPii('at 12:30:45 sharp').scrubbed).toBe(false);
  });
});

describe('identifiers', () => {
  it('removes a uuid, because it is a correlation handle', () => {
    // Not personal data in itself — but a provider that retains two prompts
    // carrying the same account id can link them, and a model has no use for a
    // uuid.
    const result = scrubPii('user aaaaaaaa-2727-4727-8727-272727272727 asked');
    expect(result.text).toBe('user [ID] asked');
  });
});

describe('selecting detectors', () => {
  it('runs only what it was asked to', () => {
    // Rule 2: scrubbing an address out of "does this look like a scam"
    // destroys the signal, so it cannot be global.
    const text = 'mail a@b.com or call +1 415 555 0132';
    const result = scrubPii(text, { kinds: ['email'] });

    expect(result.text).toBe('mail [EMAIL] or call +1 415 555 0132');
    expect(result.redactions).toEqual({ email: 1 });
  });

  it('treats an empty list as “scrub nothing”, not as “unset”', () => {
    // A prompt whose guardrails say to scrub nothing must not silently get the
    // default.
    const text = 'mail a@b.com';
    expect(scrubPii(text, { kinds: [] })).toEqual({
      text,
      redactions: {},
      scrubbed: false,
    });
  });

  it('has a placeholder for every catalogued kind', () => {
    for (const kind of PII_KINDS) {
      expect(PII_PLACEHOLDER[kind], kind).toMatch(/^\[[A-Z]+\]$/u);
    }
  });
});

describe('the function itself', () => {
  it('is pure: the same input gives the same output, repeatedly', () => {
    // The module-level patterns are `g`, which makes `lastIndex` stateful. A
    // shared RegExp would skip matches on the second call, which is exactly the
    // bug this asserts against.
    const text = 'a@b.com and c@d.com';
    const first = scrubPii(text);
    const second = scrubPii(text);
    expect(second).toEqual(first);
    expect(second.redactions).toEqual({ email: 2 });
  });

  it('is total: empty, whitespace and enormous input all answer', () => {
    expect(scrubPii('').scrubbed).toBe(false);
    expect(scrubPii('   ').text).toBe('   ');
    expect(scrubPii('x'.repeat(100_000)).scrubbed).toBe(false);
  });

  it('sums the counts for a log line', () => {
    const result = scrubPii('a@b.com c@d.com +1 415 555 0132');
    expect(totalRedactions(result.redactions)).toBe(3);
    expect(totalRedactions({})).toBe(0);
  });

  it('scrubs a realistic mixed body once, and reports each kind', () => {
    const result = scrubPii(
      'Reviewer alice@example.com (192.168.0.1) left a note for account ' +
        'bbbbbbbb-2727-4727-8727-272727272727 and asked to be called on +44 20 7946 0958.',
    );

    expect(result.redactions).toEqual({ email: 1, ip: 1, uuid: 1, phone: 1 });
    expect(result.text).not.toContain('example.com');
    expect(result.text).not.toContain('192.168');
  });
});
