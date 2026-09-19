/**
 * The remote waitlist and the kiosk (P81 · `RST-1`; ADR-089 §7, §8): joining
 * from the app, a kiosk and the host stand; the line and who a free table goes
 * to; the SMS updates; the claim window's no-show timeout; the live status and
 * the bearer link; and the estimate falling back to the heuristic.
 */

import { describe, expect, it } from 'vitest';

import { hashBearerToken } from '../../../src/modules/restaurant/bearer-token.js';
import { BUSINESS, GUEST, HOST, NOW, harness } from './support/restaurant-suite-harness.js';

const appCaller = {
  userId: GUEST,
  flags: {},
  source: 'app' as const,
  actor: { type: 'user' as const, id: GUEST },
};
const kioskCaller = {
  userId: null,
  flags: {},
  source: 'kiosk' as const,
  actor: { type: 'business' as const, id: BUSINESS },
};

function joinBody(overrides: Record<string, unknown> = {}) {
  return {
    partySize: 2,
    guestName: 'Ada',
    phone: '+447700900123',
    note: null,
    ...overrides,
  };
}

describe('joining the line', () => {
  it('quotes the wait, takes the waitlist lock and texts the place in line', async () => {
    const h = harness();
    const joined = await h.waitlist.join(appCaller, BUSINESS, joinBody(), NOW);

    expect(joined.party).toMatchObject({
      status: 'waiting',
      source: 'app',
      position: 1,
      partiesAhead: 0,
      quotedWaitMinutes: 10,
      quotedSource: 'heuristic',
    });
    // An account needs no bearer link: its page is behind its session.
    expect(joined.statusToken).toBeNull();
    expect(h.store.locks).toContain(`waitlist:${BUSINESS}`);

    const notice = h.sent()[0];
    expect(notice?.key).toBe('business.waitlist_joined');
    expect(notice?.variables).toMatchObject({
      businessName: 'The Old Hall',
      position: '1',
      waitMinutes: '10',
      statusUrl: `https://jeiger.test/waitlist/${joined.party.id}`,
    });
    expect(notice?.recipients).toEqual([{ userId: GUEST, phone: '+447700900123' }]);
    expect(h.published()[0]).toMatchObject({
      name: 'waitlist.updated',
      payload: expect.objectContaining({ change: 'joined' }),
    });
  });

  it('hands a party with no account a bearer link, once', async () => {
    const h = harness();
    const joined = await h.waitlist.join(kioskCaller, BUSINESS, joinBody(), NOW);

    expect(joined.statusToken).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(h.store.parties.get(joined.party.id)?.statusTokenHash).toBe(
      hashBearerToken(joined.statusToken as string),
    );
    expect(h.sent()[0]?.variables['statusUrl']).toBe(
      `https://jeiger.test/waitlist/status?t=${joined.statusToken}`,
    );
  });

  it('counts the parties ahead, and tells only the first it is next', async () => {
    const h = harness({ config: { 'waitlist.max_parties': 9 } });
    const first = await h.waitlist.join(appCaller, BUSINESS, joinBody(), NOW);
    const second = await h.waitlist.join(
      { ...kioskCaller },
      BUSINESS,
      joinBody({ phone: '+447700900456' }),
      new Date(NOW.getTime() + 60_000),
    );

    expect(second.party).toMatchObject({ position: 2, partiesAhead: 1, quotedWaitMinutes: 20 });
    expect(h.store.parties.get(first.party.id)?.frontNotifiedAt).not.toBeNull();
    // The head was told in its own "you joined" message; nobody gets a second.
    expect(h.sent().filter((notice) => notice.key === 'business.waitlist_ready')).toEqual([]);
  });

  it.each([
    ['the flag is off', { flagOn: false }, 'disabled'],
    ['the waitlist is closed', { waitlistOpen: false }, 'waitlist_closed'],
    ['the plan does not allow it', { allows: { reservations: false } }, 'not_eligible'],
    ['it is the guest’s own restaurant', { worksBook: true }, 'own_business'],
  ])('refuses when %s', async (_case, options, reason) => {
    const h = harness(options);
    await expect(h.waitlist.join(appCaller, BUSINESS, joinBody(), NOW)).rejects.toMatchObject({
      reason,
    });
  });

  it('refuses a party the host should take, a full line, and a second entry', async () => {
    const h = harness();
    await expect(
      h.waitlist.join(appCaller, BUSINESS, joinBody({ partySize: 13 }), NOW),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'partySize', limit: 12 } });

    await h.waitlist.join(appCaller, BUSINESS, joinBody(), NOW);
    await expect(h.waitlist.join(appCaller, BUSINESS, joinBody(), NOW)).rejects.toMatchObject({
      reason: 'already_waiting',
    });
    // The same number, from a kiosk this time.
    await expect(h.waitlist.join(kioskCaller, BUSINESS, joinBody(), NOW)).rejects.toMatchObject({
      reason: 'already_waiting',
    });

    await h.waitlist.join(kioskCaller, BUSINESS, joinBody({ phone: '+447700900222' }), NOW);
    await h.waitlist.join(kioskCaller, BUSINESS, joinBody({ phone: '+447700900333' }), NOW);
    await expect(
      h.waitlist.join(kioskCaller, BUSINESS, joinBody({ phone: '+447700900444' }), NOW),
    ).rejects.toMatchObject({ reason: 'waitlist_full', details: { limit: 3 } });
  });

  it('lets the host add a walk-in even when remote joining is closed', async () => {
    const h = harness({ waitlistOpen: false });
    const added = await h.waitlist.hostAdd(BUSINESS, joinBody({ guestName: 'Walk-in' }), HOST, NOW);
    expect(added).toMatchObject({ source: 'host', guestPhone: '+447700900123', hasAccount: false });
  });
});

describe('the front of house works the line', () => {
  async function line() {
    const h = harness({ config: { 'waitlist.max_parties': 9 } });
    const first = await h.waitlist.join(appCaller, BUSINESS, joinBody({ partySize: 6 }), NOW);
    const second = await h.waitlist.join(
      kioskCaller,
      BUSINESS,
      joinBody({ partySize: 2, phone: '+447700900456' }),
      new Date(NOW.getTime() + 60_000),
    );
    h.notifications.trigger.mockClear();
    return { h, first: first.party.id, second: second.party.id };
  }

  it('tells a party its table is ready, opens the claim window and moves the head on', async () => {
    const { h, first, second } = await line();
    const notified = await h.waitlist.hostAction(BUSINESS, first, 'notify', HOST, at(5));

    expect(notified).toMatchObject({ status: 'notified', position: null });
    expect(notified.claimDeadline).toBe(new Date(at(5).getTime() + 10 * 60_000).toISOString());
    expect(h.timers.scheduleClaimExpiry).toHaveBeenCalledWith(
      { id: first, notifiedAt: at(5) },
      10,
      at(5),
    );
    const keys = h.sent().map((notice) => notice.key);
    expect(keys).toEqual(['business.table_ready', 'business.waitlist_ready']);
    expect(h.sent()[0]?.variables['claimMinutes']).toBe('10');
    // The party now first in line was told once; a second departure does not repeat it.
    expect(h.store.parties.get(second)?.frontNotifiedAt).toEqual(at(5));
  });

  it('gives a free table to the first party in line it seats', async () => {
    const { h, second } = await line();
    const chosen = await h.waitlist.notifyNext(BUSINESS, 4, HOST, at(5));
    expect(chosen.id).toBe(second);
    await expect(h.waitlist.notifyNext(BUSINESS, 1, HOST, at(6))).rejects.toMatchObject({
      reason: 'nobody_waiting',
    });
  });

  it('seats a party, which is what the pace is measured from', async () => {
    const { h, first } = await line();
    await h.waitlist.hostAction(BUSINESS, first, 'notify', HOST, at(5));
    const seated = await h.waitlist.hostAction(BUSINESS, first, 'seat', HOST, at(9));
    expect(seated).toMatchObject({ status: 'seated', position: null });
    expect(h.store.parties.get(first)?.seatedAt).toEqual(at(9));
    expect(h.timers.cancelClaimExpiry).toHaveBeenCalledOnce();
    // Seating says nothing: the party is at the table.
    expect(h.sent().filter((notice) => notice.key === 'business.waitlist_update')).toEqual([]);
  });

  it('tells a party it was removed, and refuses an impossible move', async () => {
    const { h, first } = await line();
    const removed = await h.waitlist.hostAction(BUSINESS, first, 'remove', HOST, at(5));
    expect(removed.status).toBe('removed');
    expect(
      h.sent().find((notice) => notice.key === 'business.waitlist_update')?.variables['update'],
    ).toContain('took your party off');

    await expect(h.waitlist.hostAction(BUSINESS, first, 'seat', HOST, at(6))).rejects.toMatchObject(
      {
        reason: 'invalid_transition',
      },
    );
    await expect(h.waitlist.hostAction(GUEST, first, 'remove', HOST, at(6))).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('draws the line from the live parties, not from the page of recent history', async () => {
    // A venue that turns over more parties than the history page holds would
    // otherwise show a short queue and the wrong places (the P81a review).
    const h = harness({ config: { 'waitlist.max_parties': 9 } });
    const joined = await h.waitlist.join(appCaller, BUSINESS, joinBody(), NOW);
    for (let index = 0; index < 600; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- seeded in order, oldest first.
      const stale = await h.store.insertParty({
        businessId: BUSINESS,
        userId: null,
        source: 'host',
        partySize: 2,
        guestName: `Left ${index}`,
        guestPhoneEncrypted: null,
        guestPhoneIndex: null,
        note: null,
        quotedWaitMinutes: null,
        quotedSource: null,
        statusTokenHash: null,
        joinedAt: new Date(NOW.getTime() - (index + 10) * 60_000),
      });
      Object.assign(stale, { status: 'seated', seatedAt: at(-1), closedAt: at(-1) });
    }

    const shown = await h.waitlist.listForBusiness(BUSINESS, at(1));
    expect(shown.find((party) => party.id === joined.party.id)).toMatchObject({
      status: 'waiting',
      position: 1,
    });
  });

  it('shows the line with places, live estimates and the parties that left', async () => {
    const { h, first } = await line();
    await h.waitlist.hostAction(BUSINESS, first, 'remove', HOST, at(5));
    const parties = await h.waitlist.listForBusiness(BUSINESS, at(6));

    expect(parties).toHaveLength(2);
    expect(parties.find((party) => party.id === first)).toMatchObject({
      status: 'removed',
      position: null,
    });
    expect(parties.find((party) => party.status === 'waiting')).toMatchObject({
      position: 1,
      partiesAhead: 0,
      estimatedWaitMinutes: 10,
      guestPhone: '+447700900456',
    });
  });
});

describe('the claim window', () => {
  async function notified() {
    const h = harness();
    const joined = await h.waitlist.join(kioskCaller, BUSINESS, joinBody(), NOW);
    await h.waitlist.hostAction(BUSINESS, joined.party.id, 'notify', HOST, at(5));
    h.notifications.trigger.mockClear();
    return { h, id: joined.party.id, notifiedAt: at(5) };
  }

  it('records a no-show once the window has closed, and tells the party', async () => {
    const { h, id, notifiedAt } = await notified();
    await expect(
      h.waitlist.expireClaim({ partyId: id, notifiedAt: notifiedAt.toISOString() }, at(20)),
    ).resolves.toBe('no_show');

    expect(h.store.parties.get(id)).toMatchObject({ status: 'no_show', closedAt: at(20) });
    expect(h.sent()[0]?.variables['update']).toContain('nobody arrived in time');
  });

  it('does nothing before the window closes, for a party that was seated, or for an old window', async () => {
    const early = await notified();
    await expect(
      early.h.waitlist.expireClaim(
        { partyId: early.id, notifiedAt: early.notifiedAt.toISOString() },
        at(9),
      ),
    ).resolves.toBe('stale');

    const seated = await notified();
    await seated.h.waitlist.hostAction(BUSINESS, seated.id, 'seat', HOST, at(8));
    await expect(
      seated.h.waitlist.expireClaim(
        { partyId: seated.id, notifiedAt: seated.notifiedAt.toISOString() },
        at(20),
      ),
    ).resolves.toBe('stale');
    expect(seated.h.store.parties.get(seated.id)?.status).toBe('seated');

    const renotified = await notified();
    await expect(
      renotified.h.waitlist.expireClaim(
        { partyId: renotified.id, notifiedAt: at(1).toISOString() },
        at(20),
      ),
    ).resolves.toBe('stale');
    await expect(
      renotified.h.waitlist.expireClaim(
        { partyId: BUSINESS, notifiedAt: at(5).toISOString() },
        at(20),
      ),
    ).resolves.toBe('missing');
  });
});

describe('the live status', () => {
  it('answers an account its place, and lets it leave', async () => {
    const h = harness();
    const joined = await h.waitlist.join(appCaller, BUSINESS, joinBody(), NOW);

    await expect(h.waitlist.statusOwn(GUEST, joined.party.id, at(5))).resolves.toMatchObject({
      position: 1,
      estimatedWaitMinutes: 10,
    });
    await expect(h.waitlist.statusOwn(HOST, joined.party.id, at(5))).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(h.waitlist.listOwn(GUEST, at(5))).resolves.toHaveLength(1);

    const left = await h.waitlist.cancelOwn(GUEST, joined.party.id, at(6));
    expect(left).toMatchObject({ status: 'cancelled', position: null });
  });

  it('answers the bearer link, refuses a forged or expired one, and cancels by it', async () => {
    const h = harness();
    const joined = await h.waitlist.join(kioskCaller, BUSINESS, joinBody(), NOW);
    const token = joined.statusToken as string;

    await expect(h.waitlist.statusByToken(token, at(5))).resolves.toMatchObject({ position: 1 });
    await expect(h.waitlist.statusByToken('not-a-token', at(5))).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(h.waitlist.statusByToken(token, at(20 * 60))).rejects.toMatchObject({
      reason: 'not_found',
    });

    await expect(h.waitlist.cancelByToken(token, at(6))).resolves.toMatchObject({
      status: 'cancelled',
    });
  });

  it('re-mints the link with every later message, so the newest one works', async () => {
    const h = harness();
    const joined = await h.waitlist.join(kioskCaller, BUSINESS, joinBody(), NOW);
    const first = joined.statusToken as string;
    await h.waitlist.hostAction(BUSINESS, joined.party.id, 'notify', HOST, at(5));

    const tableReady = h.sent().find((notice) => notice.key === 'business.table_ready');
    const second = String(tableReady?.variables['statusUrl']).split('t=')[1] as string;
    expect(second).not.toBe(first);
    await expect(h.waitlist.statusByToken(second, at(6))).resolves.toMatchObject({
      status: 'notified',
    });
    await expect(h.waitlist.statusByToken(first, at(6))).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('summarises the queue for a page, and says nothing is open when it is not', async () => {
    const h = harness();
    await h.waitlist.join(appCaller, BUSINESS, joinBody(), NOW);
    await expect(h.waitlist.summary(BUSINESS, {}, at(1))).resolves.toMatchObject({
      open: true,
      partiesWaiting: 1,
      estimatedWaitMinutes: 20,
      maxPartySize: 12,
    });

    const closed = harness({ waitlistOpen: false });
    await expect(closed.waitlist.summary(BUSINESS, {}, at(1))).resolves.toMatchObject({
      open: false,
      estimatedWaitMinutes: null,
    });
  });
});

describe('the wait estimate', () => {
  it('uses the model’s minutes when it answers, and says which answered', async () => {
    const h = harness();
    h.ai.isEnabled.mockResolvedValue(true);
    h.ai.run.mockResolvedValue({ text: '{"minutes": 35}' });

    const joined = await h.waitlist.join(appCaller, BUSINESS, joinBody(), NOW);
    expect(joined.party).toMatchObject({ quotedWaitMinutes: 35, quotedSource: 'ai' });
    // Numbers only: no name, no number, no note leaves the platform.
    const [promptKey, variables] = h.ai.run.mock.calls[0] as [string, Record<string, string>];
    expect(promptKey).toBe('restaurant.wait_estimate');
    expect(Object.keys(variables).toSorted()).toEqual([
      'heuristicMinutes',
      'maxMinutes',
      'minutesPerParty',
      'partiesAhead',
      'partySize',
      'recentSeatings',
    ]);
  });

  it.each([
    ['AI is off', async (h: ReturnType<typeof harness>) => h.ai.isEnabled.mockResolvedValue(false)],
    [
      'the model answers prose',
      async (h: ReturnType<typeof harness>) => {
        h.ai.isEnabled.mockResolvedValue(true);
        h.ai.run.mockResolvedValue({ text: 'about twenty minutes' });
      },
    ],
    [
      'the model refuses',
      async (h: ReturnType<typeof harness>) => {
        h.ai.isEnabled.mockResolvedValue(true);
        h.ai.run.mockRejectedValue(new Error('refused'));
      },
    ],
    [
      'the model is too slow',
      async (h: ReturnType<typeof harness>) => {
        h.ai.isEnabled.mockResolvedValue(true);
        h.config['waitlist.estimate_timeout_ms'] = 100;
        h.ai.run.mockImplementation(
          async () =>
            new Promise((resolve) => {
              setTimeout(() => resolve({ text: '{"minutes": 35}' }), 400);
            }),
        );
      },
    ],
  ])('falls back to the heuristic when %s', async (_case, arrange) => {
    const h = harness();
    await arrange(h);
    const estimate = await h.estimator.estimate(BUSINESS, 2, 1, { allowModel: true }, NOW);
    expect(estimate).toEqual({ minutes: 20, source: 'heuristic' });
  });

  it('never asks the model for a public summary or a live read', async () => {
    const h = harness();
    h.ai.isEnabled.mockResolvedValue(true);
    h.ai.run.mockResolvedValue({ text: '{"minutes": 35}' });
    await h.waitlist.summary(BUSINESS, {}, NOW);
    expect(h.ai.run).not.toHaveBeenCalled();
  });

  it('measures the pace from recent seatings', async () => {
    const h = harness();
    const joined = await h.waitlist.join(kioskCaller, BUSINESS, joinBody(), NOW);
    const party = h.store.parties.get(joined.party.id) as { seatedAt: Date | null };
    party.seatedAt = at(-30);
    for (const [index, minutes] of [-25, -20, -15].entries()) {
      // oxlint-disable-next-line no-await-in-loop -- seeded in order; each row's time matters.
      const extra = await h.store.insertParty({
        businessId: BUSINESS,
        userId: null,
        source: 'host',
        partySize: 2,
        guestName: `Seated ${index}`,
        guestPhoneEncrypted: null,
        guestPhoneIndex: null,
        note: null,
        quotedWaitMinutes: null,
        quotedSource: null,
        statusTokenHash: null,
        joinedAt: at(minutes - 10),
      });
      Object.assign(extra, { status: 'seated', seatedAt: at(minutes), closedAt: at(minutes) });
    }
    // Seatings five minutes apart → a party ahead is five minutes.
    const estimate = await h.estimator.estimate(BUSINESS, 2, 1, { allowModel: false }, at(0));
    expect(estimate).toEqual({ minutes: 10, source: 'heuristic' });
  });
});

/** Minutes after `NOW`, as an instant — the waitlist's clock. */
function at(minutes: number): Date {
  return new Date(NOW.getTime() + minutes * 60_000);
}
