/**
 * Organizer broadcasts' pure vocabulary (P88a · TASK-088a; ADR-112).
 *
 * The throttle is the acceptance criterion's pure half: it is swept against a
 * naive definition ("count what is inside the window") for arbitrary histories,
 * and its `resetsAt` is proved to be the first instant one more would fit —
 * not merely some later instant. The CSV cell is the other thing an organizer
 * opens in a spreadsheet, so its escaping is proved against formula prefixes.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  BROADCAST_AUDIENCE_KINDS,
  BROADCAST_AUDIENCES_BY_SUBJECT,
  BROADCAST_DEEP_LINK_TEMPLATE,
  BROADCAST_STATUSES,
  BROADCAST_SUBJECT_TYPES,
  BroadcastAudienceSchema,
  broadcastAudienceAllowed,
  broadcastPath,
  broadcastSubjectPath,
  broadcastFieldErrorsOf,
  BroadcastRulesSchema,
  broadcastThrottleDecision,
  broadcastThrottleOf,
  broadcastWait,
  broadcastWaitUnits,
  BroadcastWindowLimitSchema,
  csvCell,
  DEFAULT_BROADCAST_SENDER_LIMIT,
  DEFAULT_BROADCAST_SUBJECT_LIMIT,
  DeepLinkTemplateSchema,
  toCsv,
  type BroadcastWindowLimit,
} from '../src/index.js';

const HOUR = 3_600_000;

describe('the vocabulary', () => {
  it('names three subjects — the network arrived with NET-1 (P100b, q690)', () => {
    expect(BROADCAST_SUBJECT_TYPES).toEqual(['group', 'event', 'network']);
  });

  it('gives every audience kind to at least one subject, and custom to both', () => {
    const answered = new Set(Object.values(BROADCAST_AUDIENCES_BY_SUBJECT).flat());
    expect([...answered].toSorted()).toEqual([...BROADCAST_AUDIENCE_KINDS].toSorted());
    for (const subjectType of BROADCAST_SUBJECT_TYPES) {
      expect(broadcastAudienceAllowed(subjectType, 'custom')).toBe(true);
    }
  });

  it('keeps a group to members and an event to its RSVPs and queue', () => {
    expect(broadcastAudienceAllowed('group', 'members')).toBe(true);
    expect(broadcastAudienceAllowed('group', 'going')).toBe(false);
    expect(broadcastAudienceAllowed('event', 'members')).toBe(false);
    for (const kind of ['attendees', 'going', 'maybe', 'waitlist'] as const) {
      expect(broadcastAudienceAllowed('event', kind)).toBe(true);
    }
  });

  it('keeps a network to its members, as a group is — never an event audience', () => {
    expect(BROADCAST_AUDIENCES_BY_SUBJECT.network).toEqual(['members', 'custom', 'segment']);
    for (const kind of ['attendees', 'going', 'maybe', 'waitlist'] as const) {
      expect(broadcastAudienceAllowed('network', kind)).toBe(false);
    }
  });

  it('pins the statuses the completion CHECK writes literally', () => {
    // `organizer_broadcasts_completed_check` names 'sent' and 'failed' by hand
    // (check-catalogues watches only the plain IN form). A renamed terminal
    // status fails here before it silently breaks that constraint.
    expect(BROADCAST_STATUSES).toEqual(['queued', 'sending', 'sent', 'failed']);
  });

  it('carries userIds on a custom segment and on nothing else', () => {
    const id = '4f6c1c9e-6f53-4d1b-9a55-0c9d1f0e2a11';
    expect(BroadcastAudienceSchema.safeParse({ kind: 'custom', userIds: [id] }).success).toBe(true);
    expect(BroadcastAudienceSchema.safeParse({ kind: 'custom' }).success).toBe(false);
    expect(BroadcastAudienceSchema.safeParse({ kind: 'custom', userIds: [] }).success).toBe(false);
    expect(BroadcastAudienceSchema.safeParse({ kind: 'members', userIds: [id] }).success).toBe(
      false,
    );
    expect(BroadcastAudienceSchema.safeParse({ kind: 'members' }).success).toBe(true);
  });

  it('carries a segmentId on a saved segment, which a group and a network answer and an event does not (P100e)', () => {
    const id = '4f6c1c9e-6f53-4d1b-9a55-0c9d1f0e2a11';
    expect(BroadcastAudienceSchema.safeParse({ kind: 'segment', segmentId: id }).success).toBe(
      true,
    );
    expect(BroadcastAudienceSchema.safeParse({ kind: 'segment' }).success).toBe(false);
    expect(
      BroadcastAudienceSchema.safeParse({ kind: 'segment', segmentId: id, userIds: [id] }).success,
    ).toBe(false);
    expect(BroadcastAudienceSchema.safeParse({ kind: 'members', segmentId: id }).success).toBe(
      false,
    );
    expect(broadcastAudienceAllowed('group', 'segment')).toBe(true);
    expect(broadcastAudienceAllowed('network', 'segment')).toBe(true);
    expect(broadcastAudienceAllowed('event', 'segment')).toBe(false);
  });

  it('links a notification to a path, never a variable holding a URL (q541)', () => {
    expect(DeepLinkTemplateSchema.safeParse(BROADCAST_DEEP_LINK_TEMPLATE).success).toBe(true);
    expect(BROADCAST_DEEP_LINK_TEMPLATE.replace('{{broadcastId}}', 'abc')).toBe(
      broadcastPath('abc'),
    );
  });

  it('ships working limits the schema accepts', () => {
    expect(BroadcastWindowLimitSchema.parse(DEFAULT_BROADCAST_SUBJECT_LIMIT)).toEqual({
      max: 3,
      windowHours: 24,
    });
    expect(BroadcastWindowLimitSchema.parse(DEFAULT_BROADCAST_SENDER_LIMIT)).toEqual({
      max: 10,
      windowHours: 24,
    });
  });
});

describe('broadcastThrottleDecision', () => {
  const now = new Date('2026-09-24T12:00:00.000Z');
  const limit: BroadcastWindowLimit = { max: 3, windowHours: 24 };

  it('allows until the window holds max, then refuses the next', () => {
    const sent = [1, 2].map((hours) => new Date(now.getTime() - hours * HOUR));
    expect(broadcastThrottleDecision(sent, now, limit)).toEqual({ allowed: true, inWindow: 2 });
    const full = [...sent, new Date(now.getTime() - 3 * HOUR)];
    const refused = broadcastThrottleDecision(full, now, limit);
    expect(refused.allowed).toBe(false);
    // The oldest of the three leaves the window 24 hours after it was sent.
    if (!refused.allowed) {
      expect(refused.resetsAt.toISOString()).toBe('2026-09-25T09:00:00.000Z');
    }
  });

  it('ignores what has aged out and what a skewed clock put in the future', () => {
    const sent = [
      new Date(now.getTime() - 24 * HOUR), // exactly one window ago: out
      new Date(now.getTime() - 30 * HOUR),
      new Date(now.getTime() + HOUR),
      new Date(now.getTime() - HOUR),
    ];
    expect(broadcastThrottleDecision(sent, now, limit)).toEqual({ allowed: true, inWindow: 1 });
  });

  const histories = fc.array(fc.integer({ min: -72 * 60, max: 60 }), { maxLength: 40 });
  const limits = fc.record({
    max: fc.integer({ min: 1, max: 8 }),
    windowHours: fc.integer({ min: 1, max: 48 }),
  });

  it('agrees with the naive count for any history', () => {
    fc.assert(
      fc.property(histories, limits, (minutes, rule) => {
        const sent = minutes.map((offset) => new Date(now.getTime() + offset * 60_000));
        const live = sent.filter(
          (date) => date <= now && date.getTime() + rule.windowHours * HOUR > now.getTime(),
        ).length;
        const decision = broadcastThrottleDecision(sent, now, rule);
        expect(decision.inWindow).toBe(live);
        expect(decision.allowed).toBe(live < rule.max);
      }),
    );
  });

  it('refuses until resetsAt and allows exactly from it', () => {
    fc.assert(
      fc.property(histories, limits, (minutes, rule) => {
        const sent = minutes.map((offset) => new Date(now.getTime() + offset * 60_000));
        const decision = broadcastThrottleDecision(sent, now, rule);
        if (decision.allowed) return;
        const past = sent.filter((date) => date <= now);
        const justBefore = new Date(decision.resetsAt.getTime() - 1);
        expect(broadcastThrottleDecision(past, justBefore, rule).allowed).toBe(false);
        expect(broadcastThrottleDecision(past, decision.resetsAt, rule).allowed).toBe(true);
      }),
    );
  });

  it('never lets a sequence of accepted sends put more than max in any window', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 600 }), { minLength: 1, maxLength: 60 }),
        limits,
        (gaps, rule) => {
          const accepted: Date[] = [];
          let at = now.getTime();
          for (const gap of gaps) {
            at += gap * 60_000;
            const instant = new Date(at);
            if (broadcastThrottleDecision(accepted, instant, rule).allowed) accepted.push(instant);
          }
          for (const start of accepted) {
            const inside = accepted.filter(
              (date) => date >= start && date.getTime() < start.getTime() + rule.windowHours * HOUR,
            );
            expect(inside.length).toBeLessThanOrEqual(rule.max);
          }
        },
      ),
    );
  });
});

describe('CSV', () => {
  it('quotes every cell and doubles quotes', () => {
    expect(csvCell('Ada "the" organizer')).toBe('"Ada ""the"" organizer"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell(3)).toBe('"3"');
  });

  it.each(['=HYPERLINK("x")', '+1', '-2', '@SUM(A1)', '\tx', '\rx'])(
    'makes %j inert for a spreadsheet',
    (value) => {
      expect(csvCell(value).startsWith(`"'`)).toBe(true);
    },
  );

  it('never lets a cell start a formula, whatever it holds', () => {
    fc.assert(
      fc.property(fc.string(), (value) => {
        const cell = csvCell(value);
        expect(cell.startsWith('"')).toBe(true);
        expect(cell.endsWith('"')).toBe(true);
        expect(/^"[=+\-@\t\r]/u.test(cell)).toBe(false);
      }),
    );
  });

  it('writes a header and CRLF rows (RFC 4180)', () => {
    expect(toCsv(['a', 'b'], [[1, null]])).toBe('"a","b"\r\n"1",""\r\n');
  });
});

describe('what the composers read (P88d)', () => {
  it('rounds a wait up to the minute and never below zero', () => {
    const now = new Date('2026-09-25T10:00:00.000Z');
    expect(broadcastWait(new Date(now.getTime() + 1_000), now)).toEqual({ hours: 0, minutes: 1 });
    expect(broadcastWait(new Date(now.getTime() + 3 * HOUR + 60_000), now)).toEqual({
      hours: 3,
      minutes: 1,
    });
    expect(broadcastWait(new Date(now.getTime() - HOUR), now)).toEqual({ hours: 0, minutes: 0 });
  });

  it('says a wait that is never shorter than the real one, and at most a minute longer', () => {
    fc.assert(
      fc.property(fc.integer({ min: -10 * HOUR, max: 30 * 24 * HOUR }), (delta) => {
        const now = new Date('2026-09-25T10:00:00.000Z');
        const { hours, minutes } = broadcastWait(new Date(now.getTime() + delta), now);
        const saidMs = (hours * 60 + minutes) * 60_000;
        expect(minutes).toBeLessThan(60);
        expect(saidMs).toBeGreaterThanOrEqual(Math.max(0, delta));
        expect(saidMs - Math.max(0, delta)).toBeLessThan(60_000);
      }),
    );
  });

  it('reads the 429 the API sends, keeping reason beside the facts', () => {
    const details = {
      message: 'x',
      reason: 'throttled',
      scope: 'subject',
      resetsAt: '2026-09-26T10:00:00.000Z',
      max: 3,
      windowHours: 24,
    };
    expect(broadcastThrottleOf(details)).toEqual({
      reason: 'throttled',
      scope: 'subject',
      resetsAt: '2026-09-26T10:00:00.000Z',
      max: 3,
      windowHours: 24,
    });
    expect(broadcastThrottleOf({ reason: 'quota', resetsAt: details.resetsAt })).toBeUndefined();
    expect(broadcastThrottleOf(undefined)).toBeUndefined();
  });

  it("maps details.fieldErrors' `field` to the platform's `path`, dropping what it cannot read", () => {
    expect(
      broadcastFieldErrorsOf({
        fieldErrors: [
          { field: 'title', code: 'too_long', message: 'A title is at most 120 characters.' },
          { field: 'audience.userIds', message: 'One of the people picked is no longer here.' },
          { code: 'x' },
          'nonsense',
        ],
      }),
    ).toEqual([
      { path: 'title', code: 'too_long', message: 'A title is at most 120 characters.' },
      {
        path: 'audience.userIds',
        code: 'invalid',
        message: 'One of the people picked is no longer here.',
      },
    ]);
    expect(broadcastFieldErrorsOf({ reason: 'invalid' })).toEqual([]);
    expect(broadcastFieldErrorsOf(undefined)).toEqual([]);
  });

  it('words each unit only when it is not zero', () => {
    expect(broadcastWaitUnits({ hours: 3, minutes: 20 })).toBe('hoursAndMinutes');
    expect(broadcastWaitUnits({ hours: 24, minutes: 0 })).toBe('hours');
    expect(broadcastWaitUnits({ hours: 0, minutes: 45 })).toBe('minutes');
    expect(broadcastWaitUnits({ hours: 0, minutes: 0 })).toBe('now');
  });

  it('holds the rules read to its strict shape', () => {
    const rules = {
      open: true,
      titleMaxLength: 120,
      bodyMaxLength: 5_000,
      subjectLimit: DEFAULT_BROADCAST_SUBJECT_LIMIT,
      senderLimit: DEFAULT_BROADCAST_SENDER_LIMIT,
    };
    expect(BroadcastRulesSchema.parse(rules)).toEqual(rules);
    expect(BroadcastRulesSchema.safeParse({ ...rules, extra: 1 }).success).toBe(false);
  });
});

describe('broadcastSubjectPath (P88g)', () => {
  it('names the event page or the group page, the same path on the web and the phone', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(broadcastSubjectPath({ subjectType: 'event', subjectId: id })).toBe(`/events/${id}`);
    expect(broadcastSubjectPath({ subjectType: 'group', subjectId: id })).toBe(`/groups/${id}`);
  });

  it('names nothing for a network, which has no consumer page (P100b, q916)', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(broadcastSubjectPath({ subjectType: 'network', subjectId: id })).toBeNull();
  });

  it('encodes the id, so a hand-edited one cannot add a segment', () => {
    expect(broadcastSubjectPath({ subjectType: 'group', subjectId: 'a/b' })).toBe('/groups/a%2Fb');
  });
});
