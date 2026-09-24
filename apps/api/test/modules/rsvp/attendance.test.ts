/**
 * `RSVP-3` — attendee codes, the scanner window and attendance (P86a ·
 * TASK-086a; ADR-103).
 *
 * The window arithmetic itself is swept in
 * `packages/contracts/test/event-attendance.test.ts`; what is checked here is
 * that the service asks that function, that a code is a credential rather than
 * an identifier, and that nothing turns somebody into a no-show by itself.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import {
  ALICE,
  BOB,
  CAROL,
  EVENT,
  HOST,
  NOW,
  ORGANIZER,
  STARTS,
  STRANGER,
  actor,
  harness,
  refusal,
  type Harness,
} from './support/rsvp-fakes.js';

/** Inside the shipped window: an hour before the start. */
const AT_THE_DOOR = new Date(STARTS.getTime() - 30 * 60_000);

async function attending(h: Harness): Promise<void> {
  await h.open({ capacity: 10 });
  await h.rsvps.respond(actor(ALICE), EVENT, { response: 'going', guests: 1, answers: [] }, NOW);
  await h.rsvps.respond(actor(BOB), EVENT, { response: 'maybe', guests: 0, answers: [] }, NOW);
}

describe('the attendee’s own code', () => {
  let h: Harness;

  beforeEach(async () => {
    h = harness();
    await attending(h);
  });

  it('is minted for somebody on the list, and is 43 base64url characters', async () => {
    const qr = await h.attendance.mintQr(actor(ALICE), EVENT, NOW);
    expect(qr.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(qr.eventId).toBe(EVENT);
    expect(qr.opensAt).toBe(new Date(STARTS.getTime() - 60 * 60_000).toISOString());
  });

  it('stores only its hash, never the code', async () => {
    const qr = await h.attendance.mintQr(actor(ALICE), EVENT, NOW);
    const stored = h.store.rows.find((row) => row.userId === ALICE)?.qrTokenHash ?? '';
    expect(stored).toMatch(/^[\da-f]{64}$/u);
    expect(stored).not.toContain(qr.token);
  });

  it('replaces the previous code, so a forwarded screenshot stops working', async () => {
    const first = await h.attendance.mintQr(actor(ALICE), EVENT, NOW);
    const second = await h.attendance.mintQr(actor(ALICE), EVENT, NOW);
    expect(second.token).not.toBe(first.token);

    await expect(
      h.attendance.scan(actor(ORGANIZER), EVENT, second.token, AT_THE_DOOR),
    ).resolves.toMatchObject({ userId: ALICE });
    expect(
      (await refusal(() => h.attendance.scan(actor(ORGANIZER), EVENT, first.token, AT_THE_DOOR)))
        .reason,
    ).toBe('checkin_unknown_token');
  });

  it('is refused to somebody with no RSVP, and to a stranger', async () => {
    expect((await refusal(() => h.attendance.mintQr(actor(CAROL), EVENT, NOW))).reason).toBe(
      'checkin_not_attending',
    );
    expect((await refusal(() => h.attendance.mintQr(actor(STRANGER), EVENT, NOW))).reason).toBe(
      'not_found',
    );
  });

  it('is refused when the flag is off, and when the flag store is unreachable', async () => {
    h.flagsOff.add('qr_checkin');
    expect((await refusal(() => h.attendance.mintQr(actor(ALICE), EVENT, NOW))).reason).toBe(
      'checkin_unavailable',
    );

    h.flagsOff.delete('qr_checkin');
    h.flagsThrowOn.add('qr_checkin');
    expect((await refusal(() => h.attendance.mintQr(actor(ALICE), EVENT, NOW))).reason).toBe(
      'checkin_unavailable',
    );
  });
});

describe('the scanner', () => {
  let h: Harness;

  beforeEach(async () => {
    h = harness();
    await attending(h);
  });

  it('checks somebody in and records how, and by whom', async () => {
    const qr = await h.attendance.mintQr(actor(ALICE), EVENT, NOW);
    const row = await h.attendance.scan(actor(ORGANIZER), EVENT, qr.token, AT_THE_DOOR);
    expect(row).toMatchObject({ userId: ALICE, attendance: 'checked_in', method: 'qr', guests: 1 });
    expect(h.store.checkIns).toHaveLength(1);
    expect(h.store.checkIns[0]).toMatchObject({
      action: 'checked_in',
      method: 'qr',
      recordedBy: ORGANIZER,
      guests: 1,
    });
  });

  it('works for a host as well as an editor, and is a 404 to everybody else', async () => {
    const qr = await h.attendance.mintQr(actor(ALICE), EVENT, NOW);
    await expect(
      h.attendance.scan(actor(HOST), EVENT, qr.token, AT_THE_DOOR),
    ).resolves.toBeDefined();
    expect(
      (await refusal(() => h.attendance.scan(actor(BOB), EVENT, qr.token, AT_THE_DOOR))).reason,
    ).toBe('not_found');
  });

  it('refuses a code that is not one of ours before any lookup', async () => {
    expect(
      (await refusal(() => h.attendance.scan(actor(ORGANIZER), EVENT, 'not-a-token', AT_THE_DOOR)))
        .reason,
    ).toBe('checkin_unknown_token');
  });

  it('refuses a real code presented under another event’s id', async () => {
    const qr = await h.attendance.mintQr(actor(ALICE), EVENT, NOW);
    // The same hash, but the lookup is scoped to the event in the URL.
    h.events.events.set('ffffffff-0000-4000-8000-00000000c001', {
      ...h.events.events.get(EVENT),
      eventId: 'ffffffff-0000-4000-8000-00000000c001',
    } as never);
    expect(
      (
        await refusal(() =>
          h.attendance.scan(
            actor(ORGANIZER),
            'ffffffff-0000-4000-8000-00000000c001',
            qr.token,
            AT_THE_DOOR,
          ),
        )
      ).reason,
    ).toBe('checkin_unknown_token');
  });

  it('refuses before the window opens and after it closes, and takes both its ends', async () => {
    const qr = await h.attendance.mintQr(actor(ALICE), EVENT, NOW);
    const opensAt = new Date(STARTS.getTime() - 60 * 60_000);
    const closesAt = new Date(STARTS.getTime() + (180 + 1_440) * 60_000);

    expect(
      (
        await refusal(() =>
          h.attendance.scan(actor(ORGANIZER), EVENT, qr.token, new Date(opensAt.getTime() - 1)),
        )
      ).reason,
    ).toBe('checkin_not_open');
    expect(
      (
        await refusal(() =>
          h.attendance.scan(actor(ORGANIZER), EVENT, qr.token, new Date(closesAt.getTime() + 1)),
        )
      ).reason,
    ).toBe('checkin_closed');

    await expect(
      h.attendance.scan(actor(ORGANIZER), EVENT, qr.token, closesAt),
    ).resolves.toBeDefined();
  });

  it('has no window at all on an event with no start', async () => {
    const qr = await h.attendance.mintQr(actor(ALICE), EVENT, NOW);
    h.events.set({ startsAt: null });
    expect(
      (await refusal(() => h.attendance.scan(actor(ORGANIZER), EVENT, qr.token, AT_THE_DOOR)))
        .reason,
    ).toBe('checkin_not_open');
  });

  it('refuses when the flag is off, but an organizer may still mark by hand', async () => {
    const qr = await h.attendance.mintQr(actor(ALICE), EVENT, NOW);
    h.flagsOff.add('qr_checkin');
    expect(
      (await refusal(() => h.attendance.scan(actor(ORGANIZER), EVENT, qr.token, AT_THE_DOOR)))
        .reason,
    ).toBe('checkin_unavailable');

    // Switching the scanner off must not strand somebody working a door.
    await expect(
      h.attendance.mark(actor(ORGANIZER), EVENT, [ALICE], 'checked_in', AT_THE_DOOR),
    ).resolves.toMatchObject({ checkedInCount: 1 });
  });
});

describe('marking by hand and in bulk', () => {
  let h: Harness;

  beforeEach(async () => {
    h = harness();
    await attending(h);
  });

  it('counts nobody as a no-show until somebody says so', async () => {
    const list = await h.attendance.list(actor(ORGANIZER), EVENT, AT_THE_DOOR);
    expect(list).toMatchObject({ checkedInCount: 0, noShowCount: 0, undecidedCount: 2 });
    expect(list.rows.every((row) => row.attendance === null)).toBe(true);
    expect(list.scannerOpen).toBe(true);
  });

  it('marks several people at once and keeps one history row each', async () => {
    const list = await h.attendance.mark(
      actor(ORGANIZER),
      EVENT,
      [ALICE, BOB],
      'no_show',
      AT_THE_DOOR,
    );
    expect(list.noShowCount).toBe(2);
    expect(h.store.checkIns.map((row) => row.action)).toEqual(['no_show', 'no_show']);
  });

  it('clears a mistake without erasing that it was made', async () => {
    await h.attendance.mark(actor(ORGANIZER), EVENT, [ALICE], 'checked_in', AT_THE_DOOR);
    await h.attendance.mark(actor(ORGANIZER), EVENT, [ALICE], null, AT_THE_DOOR);
    expect(h.store.rows.find((row) => row.userId === ALICE)?.attendance).toBeNull();
    expect(h.store.checkIns.map((row) => row.action)).toEqual(['checked_in', 'undone']);
  });

  it('records nothing twice for a mark that changes nothing', async () => {
    await h.attendance.mark(actor(ORGANIZER), EVENT, [ALICE], 'checked_in', AT_THE_DOOR);
    await h.attendance.mark(actor(ORGANIZER), EVENT, [ALICE], 'checked_in', AT_THE_DOOR);
    expect(h.store.checkIns).toHaveLength(1);
  });

  it('refuses somebody who is not on the list', async () => {
    expect(
      (
        await refusal(() =>
          h.attendance.mark(actor(ORGANIZER), EVENT, [CAROL], 'checked_in', AT_THE_DOOR),
        )
      ).reason,
    ).toBe('checkin_not_attending');
  });

  it('is refused outside the window, as a scan is', async () => {
    expect(
      (await refusal(() => h.attendance.mark(actor(ORGANIZER), EVENT, [ALICE], 'checked_in', NOW)))
        .reason,
    ).toBe('checkin_not_open');
  });

  it('announces what happened, with the attendance the row now carries', async () => {
    await h.attendance.mark(actor(ORGANIZER), EVENT, [ALICE], 'checked_in', AT_THE_DOOR);
    const envelopes = (
      h.bus.publish.mock.calls as unknown as [{ name: string; payload: Record<string, unknown> }][]
    )
      .map(([envelope]) => envelope)
      .filter((envelope) => envelope.name === 'rsvp.attendance_recorded');
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]?.payload).toMatchObject({
      userId: ALICE,
      attendance: 'checked_in',
      method: 'bulk',
    });
  });
});

describe('the attendee’s own history', () => {
  it('lists only the events somebody was recorded at', async () => {
    const h = harness();
    await attending(h);
    await h.attendance.mark(actor(ORGANIZER), EVENT, [ALICE], 'checked_in', AT_THE_DOOR);

    const mine = await h.attendance.historyOf(ALICE, 25, 0);
    expect(mine.total).toBe(1);
    expect(mine.items[0]).toMatchObject({ eventId: EVENT, attendance: 'checked_in' });

    // BOB said Maybe and nobody scanned him: absent, rather than listed as a
    // no-show.
    await expect(h.attendance.historyOf(BOB, 25, 0)).resolves.toMatchObject({ total: 0 });
  });
});
