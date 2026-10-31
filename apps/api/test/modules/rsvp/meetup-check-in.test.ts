/**
 * TASK-223 · `RSVP-3` for a Meetup's guests (PRD §12 q1343).
 *
 * `MeetupCheckInService` over an in-memory guest store: who gets a code, that
 * only its hash is kept and a new ask replaces it, the hosts' scan inside the
 * window, one check-in per guest, the undo, and where `qr_checkin` is asked.
 * The real store's lock and the migration's CHECKs are
 * `meetup-checkin.integration.test.ts`'s.
 */

import { createHash } from 'node:crypto';

import type { MeetupGuestStatus } from '@jeiger/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import type { MeetupGuestRow } from '../../../src/modules/rsvp/meetup/meetup-guest.entity.js';
import { MeetupCheckInService } from '../../../src/modules/rsvp/meetup/meetup-check-in.service.js';
import { RsvpRejectedError } from '../../../src/modules/rsvp/rsvp-errors.js';

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const OTHER_EVENT = '6c1f9b1f-9b63-4b5f-8c5f-3e7a2e2d3b22';
const HOST = '00000000-0000-4000-8000-000000000001';
const STRANGER = '00000000-0000-4000-8000-000000000002';
const ANA = '00000000-0000-4000-8000-000000000003';
const STARTS = new Date('2026-11-07T19:00:00.000Z');
/** Half an hour before the start: inside the shipped one-hour opening. */
const AT_THE_DOOR = new Date(STARTS.getTime() - 30 * 60_000);
const MINUTE = 60_000;

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

function guestRow(id: string, status: MeetupGuestStatus, extra: Partial<MeetupGuestRow> = {}) {
  return {
    id,
    eventId: EVENT,
    userId: null,
    name: id,
    emailEncrypted: null,
    emailIndex: null,
    status,
    plusOnes: 0,
    plusOneNames: [],
    answers: [],
    firstRsvpAt: new Date('2026-10-30T10:00:00.000Z'),
    answeredAt: new Date('2026-10-30T10:00:00.000Z'),
    approvedBy: null,
    passHash: null,
    passExpiresAt: null,
    source: 'share_link',
    invitedBy: null,
    invitedAt: null,
    inviteTokenEncrypted: null,
    lastSentAt: null,
    qrTokenHash: null,
    qrIssuedAt: null,
    checkedInAt: null,
    checkedInBy: null,
    checkInMethod: null,
    createdAt: new Date('2026-10-30T10:00:00.000Z'),
    ...extra,
  } as MeetupGuestRow;
}

function harness() {
  const rows: MeetupGuestRow[] = [];
  const flags: Record<string, boolean> = { meetup_rsvp: true, qr_checkin: true };
  const store = {
    byUser: async (eventId: string, userId: string) =>
      rows.find((row) => row.eventId === eventId && row.userId === userId),
    byPass: async (eventId: string, passHash: string) =>
      rows.find((row) => row.eventId === eventId && row.passHash === passHash),
    byQrHash: async (eventId: string, hash: string) =>
      rows.find((row) => row.eventId === eventId && row.qrTokenHash === hash),
    lockById: async (eventId: string, id: string) =>
      rows.find((row) => row.eventId === eventId && row.id === id),
    update: async (id: string, patch: Partial<MeetupGuestRow>) => {
      const row = rows.find((candidate) => candidate.id === id);
      if (row !== undefined) Object.assign(row, patch);
    },
  };
  const facts = (eventId: string) => ({
    eventId,
    type: 'meetup' as const,
    status: 'published' as const,
    startsAt: STARTS,
    durationMin: 120,
  });
  const events = {
    factsFor: async (eventId: string) => (eventId === EVENT ? facts(eventId) : undefined),
    roleOf: async (userId: string) => (userId === HOST ? 'editor' : 'none'),
  };
  const config: Record<string, number> = {
    'rsvp.checkin_opens_before_minutes': 60,
    'rsvp.checkin_closes_after_minutes': 1440,
  };
  const service = new MeetupCheckInService(
    { transaction: async (work: (manager: unknown) => unknown) => work({}) } as never,
    store as never,
    events as never,
    { isOn: async (key: string) => flags[key] ?? false } as never,
    { get: async (key: string) => config[key] } as never,
  );
  const host = { userId: HOST, entitlement: {} as never, flags: {} };
  return { rows, flags, service, host };
}

async function reasonOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RsvpRejectedError) return error.reason;
    throw error;
  }
  return 'resolved';
}

describe('a Meetup guest’s own code', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
    h.rows.push(guestRow('ana', 'going', { userId: ANA }));
    h.rows.push(guestRow('visitor', 'approved', { passHash: sha256('pass-of-the-visitor') }));
    h.rows.push(guestRow('maybe', 'maybe', { userId: STRANGER }));
  });

  it('is minted for a guest who is going, and only its hash is kept', async () => {
    const qr = await h.service.mintQr({ kind: 'user', userId: ANA }, EVENT, {}, {}, AT_THE_DOOR);
    expect(qr.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(qr.opensAt).toBe(new Date(STARTS.getTime() - 60 * MINUTE).toISOString());
    const stored = h.rows.find((row) => row.id === 'ana')?.qrTokenHash;
    expect(stored).toBe(sha256(qr.token));
    expect(stored).not.toContain(qr.token);
  });

  it('is minted with a guest pass for an approved visitor', async () => {
    const qr = await h.service.mintQr(
      { kind: 'pass', pass: 'pass-of-the-visitor' },
      EVENT,
      {},
      {},
      AT_THE_DOOR,
    );
    expect(h.rows.find((row) => row.id === 'visitor')?.qrTokenHash).toBe(sha256(qr.token));
  });

  it('replaces the last code, so a forwarded one stops scanning', async () => {
    const first = await h.service.mintQr({ kind: 'user', userId: ANA }, EVENT, {}, {});
    await h.service.mintQr({ kind: 'user', userId: ANA }, EVENT, {}, {});
    expect(await reasonOf(h.service.scan(h.host, EVENT, first.token, AT_THE_DOOR))).toBe(
      'checkin_unknown_token',
    );
  });

  it('is refused to a Maybe, and to nobody known', async () => {
    expect(
      await reasonOf(h.service.mintQr({ kind: 'user', userId: STRANGER }, EVENT, {}, {})),
    ).toBe('checkin_not_attending');
    expect(
      await reasonOf(h.service.mintQr({ kind: 'pass', pass: 'not-a-pass' }, EVENT, {}, {})),
    ).toBe('checkin_not_attending');
  });

  it('asks qr_checkin, and a Meetup with RSVPs closed is a 404', async () => {
    h.flags['qr_checkin'] = false;
    expect(await reasonOf(h.service.mintQr({ kind: 'user', userId: ANA }, EVENT, {}, {}))).toBe(
      'checkin_unavailable',
    );
    h.flags['meetup_rsvp'] = false;
    expect(await reasonOf(h.service.mintQr({ kind: 'user', userId: ANA }, EVENT, {}, {}))).toBe(
      'not_found',
    );
  });
});

describe('the hosts at the door', () => {
  let h: ReturnType<typeof harness>;
  let token: string;
  beforeEach(async () => {
    h = harness();
    h.rows.push(guestRow('ana', 'going', { userId: ANA, plusOnes: 2 }));
    h.rows.push(guestRow('waiting', 'waitlist'));
    token = (await h.service.mintQr({ kind: 'user', userId: ANA }, EVENT, {}, {})).token;
  });

  it('checks a guest in once; a second scan changes nothing and says so', async () => {
    const first = await h.service.scan(h.host, EVENT, token, AT_THE_DOOR);
    expect(first.alreadyCheckedIn).toBe(false);
    expect(first.guest.checkedInAt).toBe(AT_THE_DOOR.toISOString());
    expect(first.guest.plusOnes).toBe(2);

    const later = new Date(AT_THE_DOOR.getTime() + 5 * MINUTE);
    const second = await h.service.scan(h.host, EVENT, token, later);
    expect(second.alreadyCheckedIn).toBe(true);
    expect(second.guest.checkedInAt).toBe(AT_THE_DOOR.toISOString());
    expect(h.rows.find((row) => row.id === 'ana')?.checkInMethod).toBe('qr');
  });

  it('answers a code from another event the same as no code', async () => {
    const row = h.rows.find((candidate) => candidate.id === 'ana');
    if (row === undefined) throw new Error('no row');
    row.eventId = OTHER_EVENT;
    expect(await reasonOf(h.service.scan(h.host, EVENT, token, AT_THE_DOOR))).toBe(
      'checkin_unknown_token',
    );
    expect(await reasonOf(h.service.scan(h.host, EVENT, 'not-a-code', AT_THE_DOOR))).toBe(
      'checkin_unknown_token',
    );
  });

  it('opens an hour before the start and shuts a day after the end', async () => {
    const early = new Date(STARTS.getTime() - 61 * MINUTE);
    const late = new Date(STARTS.getTime() + 120 * MINUTE + 1441 * MINUTE);
    expect(await reasonOf(h.service.scan(h.host, EVENT, token, early))).toBe('checkin_not_open');
    expect(await reasonOf(h.service.scan(h.host, EVENT, token, late))).toBe('checkin_closed');
    expect(await reasonOf(h.service.checkIn(h.host, EVENT, 'ana', early))).toBe('checkin_not_open');
  });

  it('is a 404 to anybody who is not a host', async () => {
    const stranger = { ...h.host, userId: STRANGER };
    expect(await reasonOf(h.service.scan(stranger, EVENT, token, AT_THE_DOOR))).toBe('not_found');
    expect(await reasonOf(h.service.checkIn(stranger, EVENT, 'ana', AT_THE_DOOR))).toBe(
      'not_found',
    );
  });

  it('asks qr_checkin for a scan but not for the manual mark or the undo', async () => {
    h.flags['qr_checkin'] = false;
    expect(await reasonOf(h.service.scan(h.host, EVENT, token, AT_THE_DOOR))).toBe(
      'checkin_unavailable',
    );
    expect((await h.service.checkIn(h.host, EVENT, 'ana', AT_THE_DOOR)).guest.checkedInAt).toBe(
      AT_THE_DOOR.toISOString(),
    );
    expect(h.rows.find((row) => row.id === 'ana')?.checkInMethod).toBe('manual');
    expect((await h.service.undo(h.host, EVENT, 'ana', AT_THE_DOOR)).guest.checkedInAt).toBeNull();
    expect(h.rows.find((row) => row.id === 'ana')?.checkInMethod).toBeNull();
  });

  it('refuses a guest who is not going', async () => {
    expect(await reasonOf(h.service.checkIn(h.host, EVENT, 'waiting', AT_THE_DOOR))).toBe(
      'checkin_not_attending',
    );
  });
});
