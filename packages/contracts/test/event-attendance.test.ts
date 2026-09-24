/**
 * `RSVP-3`'s pure rules (P86a · ADR-103).
 *
 * The scanner window is the one figure the API refuses on and every surface
 * draws — a scanner that opens a minute before the server would is a queue of
 * people being told "not yet" by a screen that said "ready" — so it is swept
 * against a naive reference rather than spot-checked.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  ATTENDANCE_STATUSES,
  ATTENDEE_QR_BORDER,
  ATTENDEE_QR_ECC,
  AttendanceWriteSchema,
  CHECK_IN_ACTIONS,
  CHECK_IN_METHODS,
  CheckInScanSchema,
  checkInWindow,
  isWithinCheckInWindow,
  looksLikeAttendeeToken,
  qrPathData,
} from '../src/event-attendance.js';

const MINUTE = 60_000;
const START = Date.parse('2026-09-23T18:00:00.000Z');

describe('the vocabularies', () => {
  it('has exactly two attendance statuses, and “nobody has said” is not one of them', () => {
    // `null` is the absence of a row, not a third value: "we do not know" and
    // "they did not come" are different, and a console that showed every
    // unscanned attendee as a no-show would libel an event nobody scanned at.
    expect([...ATTENDANCE_STATUSES]).toEqual(['checked_in', 'no_show']);
  });

  it('records how a row was written and keeps a reversal in the history', () => {
    expect([...CHECK_IN_METHODS]).toEqual(['qr', 'manual', 'bulk']);
    expect([...CHECK_IN_ACTIONS]).toEqual(['checked_in', 'no_show', 'undone']);
  });
});

describe('looksLikeAttendeeToken', () => {
  it('accepts exactly the shape 32 CSPRNG bytes take in base64url', () => {
    expect(looksLikeAttendeeToken('a'.repeat(43))).toBe(true);
    expect(looksLikeAttendeeToken('-_'.repeat(21) + 'A')).toBe(true);
  });

  it('refuses anything else before a lookup happens', () => {
    expect(looksLikeAttendeeToken('a'.repeat(42))).toBe(false);
    expect(looksLikeAttendeeToken('a'.repeat(44))).toBe(false);
    expect(looksLikeAttendeeToken('a'.repeat(42) + '=')).toBe(false);
    expect(looksLikeAttendeeToken('')).toBe(false);
    expect(looksLikeAttendeeToken(null)).toBe(false);
    expect(looksLikeAttendeeToken(42)).toBe(false);
  });
});

describe('checkInWindow', () => {
  it('opens before the start and closes after the end, at the shipped offsets', () => {
    const window = checkInWindow(new Date(START), 120, 60, 1_440);
    expect(window?.opensAt.toISOString()).toBe(new Date(START - 60 * MINUTE).toISOString());
    // 18:00 + 2h = 20:00, then 24h.
    expect(window?.closesAt.toISOString()).toBe(
      new Date(START + 120 * MINUTE + 1_440 * MINUTE).toISOString(),
    );
  });

  it('measures the close from the end, so a long event keeps its scanner', () => {
    // PRD §12 q637: measured from the start instead, a ten-hour festival would
    // shut its scanner fourteen hours after the last guest left.
    const long = checkInWindow(new Date(START), 600, 60, 1_440);
    const short = checkInWindow(new Date(START), 60, 60, 1_440);
    expect(long?.closesAt.getTime()).toBeGreaterThan(short?.closesAt.getTime() ?? 0);
    expect((long?.closesAt.getTime() ?? 0) - (short?.closesAt.getTime() ?? 0)).toBe(540 * MINUTE);
  });

  it('ends an event that never said how long it runs at its start', () => {
    const window = checkInWindow(new Date(START), null, 60, 1_440);
    expect(window?.closesAt.toISOString()).toBe(new Date(START + 1_440 * MINUTE).toISOString());
  });

  it('has no window around an event with no start', () => {
    expect(checkInWindow(null, 60, 60, 1_440)).toBeNull();
    expect(isWithinCheckInWindow(null, new Date())).toBe(false);
  });

  it('agrees with the naive definition for every combination', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -5_000, max: 5_000 }),
        fc.option(fc.integer({ min: 0, max: 1_440 }), { nil: null }),
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 0, max: 2_880 }),
        fc.integer({ min: -10_000, max: 10_000 }),
        (startOffset, durationMin, before, after, nowOffset) => {
          const startsAt = new Date(START + startOffset * MINUTE);
          const now = new Date(START + nowOffset * MINUTE);
          const window = checkInWindow(startsAt, durationMin, before, after);

          const opens = startsAt.getTime() - before * MINUTE;
          const closes = startsAt.getTime() + (durationMin ?? 0) * MINUTE + after * MINUTE;
          const expected = now.getTime() >= opens && now.getTime() <= closes;

          expect(isWithinCheckInWindow(window, now)).toBe(expected);
        },
      ),
    );
  });

  it('includes both ends, so the first and last second of the window work', () => {
    const window = checkInWindow(new Date(START), 60, 60, 1_440);
    expect(isWithinCheckInWindow(window, window?.opensAt ?? new Date())).toBe(true);
    expect(isWithinCheckInWindow(window, window?.closesAt ?? new Date())).toBe(true);
    expect(isWithinCheckInWindow(window, new Date((window?.opensAt.getTime() ?? 0) - 1))).toBe(
      false,
    );
    expect(isWithinCheckInWindow(window, new Date((window?.closesAt.getTime() ?? 0) + 1))).toBe(
      false,
    );
  });

  it('refuses to let a negative offset invert the window', () => {
    const window = checkInWindow(new Date(START), -120, -60, -10);
    expect(window?.opensAt.getTime()).toBe(START);
    expect(window?.closesAt.getTime()).toBe(START);
  });
});

describe('wire shapes', () => {
  it('takes a scan as a token and nothing else', () => {
    expect(CheckInScanSchema.parse({ token: 'x'.repeat(43) }).token).toHaveLength(43);
    expect(CheckInScanSchema.safeParse({ token: 'x', userId: 'y' }).success).toBe(false);
  });

  it('is one request for manual and bulk, and clears a mistake with null', () => {
    expect(
      AttendanceWriteSchema.parse({ userIds: [crypto.randomUUID()], status: null }).status,
    ).toBeNull();
    expect(AttendanceWriteSchema.safeParse({ userIds: [], status: 'checked_in' }).success).toBe(
      false,
    );
    expect(
      AttendanceWriteSchema.safeParse({ userIds: [crypto.randomUUID()], status: 'maybe' }).success,
    ).toBe(false);
  });
});

describe('drawing the code (P86c)', () => {
  it('draws one unit square per dark module, in matrix units', () => {
    // `M x y h1 v1 h-1 z` — x then y, so a caller that transposed the matrix
    // would draw a mirrored code that no scanner reads.
    expect(
      qrPathData([
        [true, false],
        [false, true],
      ]),
    ).toBe('M0 0h1v1h-1zM1 1h1v1h-1z');
  });

  it('draws nothing for an empty matrix and for an all-light one', () => {
    expect(qrPathData([])).toBe('');
    expect(qrPathData([[false, false]])).toBe('');
  });

  it('emits one subpath per dark module, whatever the shape', () => {
    fc.assert(
      fc.property(
        fc.array(fc.array(fc.boolean(), { minLength: 1, maxLength: 12 }), {
          minLength: 1,
          maxLength: 12,
        }),
        (modules) => {
          const dark = modules.flat().filter(Boolean).length;
          const path = qrPathData(modules);
          expect(path.split('M').length - 1).toBe(dark);
        },
      ),
    );
  });

  it('fixes the error correction level and leaves the quiet zone to the surface', () => {
    // Both clients encode with the same settings, so the code on a phone and
    // the code on a laptop are the same code; the border is drawn in the
    // surface's own units because a border in modules scales with the matrix.
    expect(ATTENDEE_QR_ECC).toBe('M');
    expect(ATTENDEE_QR_BORDER).toBe(0);
  });
});
