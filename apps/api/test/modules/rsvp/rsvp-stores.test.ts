/**
 * `RsvpStore` and `TicketStore` — the branches a database cannot show.
 *
 * The SQL runs against PostgreSQL in the integration suites. Here: which
 * manager a read uses, how a raw row (a `bigint` as a string, a missing row)
 * becomes a number, which optional filters reach a query builder, and that the
 * empty-input short circuits never reach the database at all.
 */

import { describe, expect, it } from 'vitest';
import {
  ACTIVE_EVENT_WAITLIST_STATUSES,
  COUNTED_RSVP_STATUSES,
  LISTED_RSVP_STATUSES,
} from '@jeiger/contracts';

import { RsvpStore } from '../../../src/modules/rsvp/rsvp.store.js';
import type { RsvpRow } from '../../../src/modules/rsvp/entities/rsvp.entity.js';
import { TicketStore, minorUnits } from '../../../src/modules/rsvp/tickets/ticket.store.js';
import type { TicketOrderRow } from '../../../src/modules/rsvp/tickets/ticket.entity.js';

import { fakeDb } from './support/fake-db.js';

const EVENT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-09-01T12:00:00Z');

function listedRow(id: string, status: string): RsvpRow {
  return { id, status } as unknown as RsvpRow;
}

describe('RsvpStore', () => {
  it('settings, find and waitlist reads answer undefined for a missing row', async () => {
    const db = fakeDb();
    const store = new RsvpStore(db.dataSource);
    expect(await store.settingsFor(EVENT)).toBeUndefined();
    expect(await store.find(EVENT, USER, db.manager)).toBeUndefined();
    expect(await store.waitlistEntryOf(EVENT, USER)).toBeUndefined();
    expect(await store.waitlistEntry('w1')).toBeUndefined();
    expect(await store.rsvpByQrHash(EVENT, 'hash')).toBeUndefined();

    db.queue('findOne', { id: 's' }, { id: 'r' }, { id: 'w' }, { id: 'w2' }, { id: 'q' });
    expect(await store.settingsFor(EVENT)).toEqual({ id: 's' });
    expect(await store.find(EVENT, USER)).toEqual({ id: 'r' });
    expect(await store.waitlistEntryOf(EVENT, USER)).toEqual({ id: 'w' });
    expect(await store.waitlistEntry('w1')).toEqual({ id: 'w2' });
    expect(await store.rsvpByQrHash(EVENT, 'hash')).toEqual({ id: 'q' });
  });

  it('writes upsert, save and update-then-reread', async () => {
    const db = fakeDb();
    const store = new RsvpStore(db.dataSource);
    db.queue('findOneOrFail', { eventId: EVENT }, { id: 'r1' }, { id: 'w1' });
    const settings = await store.saveSettings(
      {
        eventId: EVENT,
        capacity: 10,
        opensAt: NOW,
        closesAt: NOW,
        maxGuests: 1,
        questions: [],
        waitlistEnabled: true,
        updatedBy: USER,
      },
      db.manager,
    );
    expect(settings).toEqual({ eventId: EVENT });
    expect(db.callsOf('upsert')[0]?.args[1]).toEqual(['eventId']);

    expect(await store.update('r1', { guests: 2 }, db.manager)).toEqual({ id: 'r1' });
    expect(db.callsOf('update')[0]?.args).toEqual([{ id: 'r1' }, { guests: 2 }]);
    expect(await store.updateWaitlistEntry('w1', { guests: 1 }, db.manager)).toEqual({
      id: 'w1',
    });

    const inserted = await store.insert(
      {
        eventId: EVENT,
        groupId: null,
        userId: USER,
        status: 'going',
        guests: 0,
        answers: [],
        respondedAt: NOW,
        firstGoingAt: NOW,
        addedBy: null,
        removedBy: null,
      },
      db.manager,
    );
    expect(inserted.userId).toBe(USER);
    const entry = await store.insertWaitlistEntry(
      {
        eventId: EVENT,
        groupId: null,
        userId: USER,
        status: 'waiting',
        guests: 0,
        priority: false,
        joinedAt: NOW,
      },
      db.manager,
    );
    expect(entry.status).toBe('waiting');
    const checkIn = await store.insertCheckIn(
      {
        eventId: EVENT,
        rsvpId: 'r1',
        userId: USER,
        action: 'checked_in',
        method: 'qr',
        guests: 0,
        recordedBy: USER,
        recordedAt: NOW,
      },
      db.manager,
    );
    expect(checkIn.rsvpId).toBe('r1');
    await store.lockEvent(EVENT, db.manager);
    expect(db.queryParams(0)).toEqual([EVENT]);
  });

  it('headcount passes the counted statuses, a null exclusion and the caller now', async () => {
    const db = fakeDb();
    const store = new RsvpStore(db.dataSource);
    expect(await store.headcount(EVENT, undefined, undefined, NOW)).toBe(0);
    expect(db.queryParams(0)).toEqual([EVENT, [...COUNTED_RSVP_STATUSES], null, NOW]);
    db.queue('query', [{ total: 7 }]);
    expect(await store.headcount(EVENT, db.manager, USER, NOW)).toBe(7);
    expect(db.queryParams(1)[2]).toBe(USER);
    // The default `now` is the moment of the call.
    await store.headcount(EVENT);
    expect(db.queryParams(2)[3]).toBeInstanceOf(Date);
  });

  it('counts fall back to zeros and pass a row through', async () => {
    const db = fakeDb();
    const store = new RsvpStore(db.dataSource);
    expect(await store.counts(EVENT)).toEqual({ going: 0, maybe: 0, headcount: 0 });
    db.queue('query', [{ going: 2, maybe: 1, headcount: 4 }]);
    expect(await store.counts(EVENT)).toEqual({ going: 2, maybe: 1, headcount: 4 });

    expect(await store.waitlistCounts(EVENT)).toEqual({ waiting: 0, offered: 0 });
    db.queue('query', [{ waiting: 3, offered: 1 }]);
    expect(await store.waitlistCounts(EVENT, db.manager)).toEqual({ waiting: 3, offered: 1 });

    expect(await store.attendanceCounts(EVENT)).toEqual({
      checkedIn: 0,
      noShow: 0,
      undecided: 0,
    });
    db.queue('query', [{ checkedIn: 1, noShow: 2, undecided: 3 }]);
    expect(await store.attendanceCounts(EVENT)).toEqual({
      checkedIn: 1,
      noShow: 2,
      undecided: 3,
    });

    expect(await store.firstTimers(EVENT)).toBe(0);
    db.queue('query', [{ total: 5 }]);
    expect(await store.firstTimers(EVENT)).toBe(5);

    expect(await store.deleteCheckInsBefore(NOW, 100)).toBe(0);
    db.queue('query', [{ deleted: 9 }]);
    expect(await store.deleteCheckInsBefore(NOW, 100)).toBe(9);

    expect(await store.goingCountForGroup('g')).toBe(0);
    db.queue('query', [{ count: 4 }]);
    expect(await store.goingCountForGroup('g')).toBe(4);
  });

  it('listed orders going before maybe and anything unlisted last', async () => {
    const db = fakeDb();
    const store = new RsvpStore(db.dataSource);
    db.queue('find', [
      listedRow('a', 'maybe'),
      listedRow('b', 'not_going'),
      listedRow('c', 'going'),
    ]);
    const listed = await store.listed(EVENT, ['going', 'maybe', 'not_going']);
    expect(listed.map((r) => r.id)).toEqual(['c', 'a', 'b']);
    // The default status list is the listed one.
    await store.listed(EVENT);
    expect(db.callsOf('find')).toHaveLength(2);
    expect(LISTED_RSVP_STATUSES[0]).toBe('going');
  });

  it('admin lists add only the filters that were given', async () => {
    const db = fakeDb();
    const store = new RsvpStore(db.dataSource);
    db.queue('getManyAndCount', [[{ id: 'r' }], 1]);
    expect(await store.adminList({ limit: 10, offset: 0 })).toEqual({
      items: [{ id: 'r' }],
      total: 1,
    });
    expect(db.callsOf('qb.andWhere')).toHaveLength(0);

    await store.adminList({
      eventId: EVENT,
      userId: USER,
      statuses: ['going'],
      limit: 10,
      offset: 0,
    });
    expect(db.callsOf('qb.andWhere')).toHaveLength(3);
    // An empty status list is no filter.
    await store.adminList({ statuses: [], limit: 10, offset: 0 });
    expect(db.callsOf('qb.andWhere')).toHaveLength(3);

    await store.adminWaitlist({ limit: 5, offset: 0 });
    await store.adminWaitlist({
      eventId: EVENT,
      userId: USER,
      statuses: ['waiting'],
      limit: 5,
      offset: 0,
    });
    await store.adminWaitlist({ statuses: [], limit: 5, offset: 0 });
    expect(db.callsOf('qb.andWhere')).toHaveLength(6);

    await store.adminAttendance({ statuses: ['checked_in'], limit: 5, offset: 0 });
    await store.adminAttendance({
      eventId: EVENT,
      userId: USER,
      statuses: ['no_show'],
      limit: 5,
      offset: 0,
    });
    expect(db.callsOf('qb.andWhere')).toHaveLength(8);
  });

  it('id-only reads map rows and short-circuit an empty id list', async () => {
    const db = fakeDb();
    const store = new RsvpStore(db.dataSource);
    db.queue('find', [{ userId: 'u1' }, { userId: 'u2' }]);
    expect(await store.userIdsWith(EVENT, ['going'])).toEqual(['u1', 'u2']);
    db.queue('find', [{ eventId: 'e1' }]);
    expect(await store.attendingEventIds(USER)).toEqual(['e1']);
    expect(await store.attendingAmong(EVENT, [])).toEqual([]);
    db.queue('find', [{ userId: 'u3' }]);
    expect(await store.attendingAmong(EVENT, ['u3'])).toEqual(['u3']);
    expect(await store.broadcastFactsAmong(EVENT, [])).toEqual([]);
    expect(db.callsOf('query')).toHaveLength(0);

    db.queue('query', [{ user_id: 'a' }, { user_id: 'b' }], [{ user_id: 'c' }]);
    expect(await store.rsvpPageWith(EVENT, ['going'], null, 2)).toEqual(['a', 'b']);
    expect(await store.activeWaitlistPage(EVENT, 'a', 2)).toEqual(['c']);
    expect(db.queryParams(1)[1]).toEqual([...ACTIVE_EVENT_WAITLIST_STATUSES]);
  });

  it('counts coerce the driver value and default to zero', async () => {
    const db = fakeDb();
    const store = new RsvpStore(db.dataSource);
    expect(await store.rsvpCountWith(EVENT, ['going'])).toBe(0);
    expect(await store.activeWaitlistCount(EVENT)).toBe(0);
    db.queue('query', [{ n: '3' }], [{ n: 4 }]);
    expect(await store.rsvpCountWith(EVENT, ['going'])).toBe(3);
    expect(await store.activeWaitlistCount(EVENT)).toBe(4);
    db.queue('count', 6, 2);
    expect(await store.goingCountOf(USER)).toBe(6);
    expect(await store.attendedCountOf(USER)).toBe(2);
  });

  it('broadcast facts map snake case and coerce guests and dates', async () => {
    const db = fakeDb();
    const store = new RsvpStore(db.dataSource);
    db.queue('query', [
      {
        user_id: USER,
        status: 'waitlist',
        guests: '2',
        responded_at: '2026-09-01T12:00:00.000Z',
        attendance: null,
      },
    ]);
    expect(await store.broadcastFactsAmong(EVENT, [USER])).toEqual([
      { userId: USER, status: 'waitlist', guests: 2, respondedAt: NOW, attendance: null },
    ]);
  });

  it('queue, history and erasure reads', async () => {
    const db = fakeDb();
    const store = new RsvpStore(db.dataSource);
    db.queue('find', [{ id: 'w' }], [{ id: 'l' }]);
    expect(await store.waitlistEntries(EVENT)).toEqual([{ id: 'w' }]);
    expect(await store.lapsedOffers(EVENT, NOW, db.manager)).toEqual([{ id: 'l' }]);
    db.queue('findAndCount', [[{ id: 'h' }], 1]);
    expect(await store.attendanceHistoryOf(USER, 10, 0)).toEqual({
      items: [{ id: 'h' }],
      total: 1,
    });
    await store.allFor(EVENT);
    await store.ofUser(USER);
    await store.waitlistEntriesOfUser(USER);
    await store.checkInsOfUser(USER);
    expect(db.callsOf('find').map((c) => c.entity)).toEqual([
      'WaitlistEntryRow',
      'WaitlistEntryRow',
      'RsvpRow',
      'RsvpRow',
      'WaitlistEntryRow',
      'CheckInRow',
    ]);
  });

  it('erase sums deletes and forgets, treating a missing affected as zero', async () => {
    const db = fakeDb();
    const store = new RsvpStore(db.dataSource);
    db.queue('delete', { affected: 2 }, { affected: undefined }, { affected: 1 });
    db.queue(
      'update',
      { affected: 1 },
      { affected: undefined },
      { affected: 1 },
      { affected: 1 },
      { affected: 1 },
      { affected: 1 },
    );
    expect(await store.erase(USER, db.manager)).toEqual({ deleted: 3, forgotten: 5 });
  });
});

describe('TicketStore', () => {
  it('minorUnits reads numbers, bigint strings, null and garbage', () => {
    expect(minorUnits(null)).toBe(0);
    expect(minorUnits(12)).toBe(12);
    expect(minorUnits('345')).toBe(345);
    expect(minorUnits('abc')).toBe(0);
    expect(minorUnits(Number.NaN)).toBe(0);
  });

  it('tier and promo reads go through the repository', async () => {
    const db = fakeDb();
    const store = new TicketStore(db.dataSource);
    db.queue('find', [{ id: 't' }], [{ id: 'p' }]);
    expect(await store.listTiers(EVENT)).toEqual([{ id: 't' }]);
    expect(await store.listPromos(EVENT)).toEqual([{ id: 'p' }]);
    expect(await store.findTier('t', db.manager)).toBeNull();
    expect(await store.findPromo('p')).toBeNull();
    db.queue('count', 2, 3);
    expect(await store.countTiers(EVENT)).toBe(2);
    expect(await store.countPromos(EVENT)).toBe(3);

    await store.findPromoByCode(EVENT, 'spring10');
    expect(db.callsOf('findOne').at(-1)?.args[0]).toEqual({
      where: { eventId: EVENT, code: 'SPRING10' },
    });
  });

  it('insert upper-cases a promo code and an empty patch writes nothing', async () => {
    const db = fakeDb();
    const store = new TicketStore(db.dataSource);
    const promo = await store.insertPromo({
      eventId: EVENT,
      code: 'early',
      kind: 'pct',
      value: 10,
      maxRedemptions: null,
      maxPerUser: 1,
      startsAt: null,
      expiresAt: null,
      tierIds: [],
      active: true,
      createdBy: USER,
    });
    expect(promo.code).toBe('EARLY');

    await store.patchTier('t', {});
    await store.patchPromo('p', {});
    await store.patchOrder(db.manager, 'o', {});
    await store.patchPayout(db.manager, EVENT, {});
    expect(db.callsOf('update')).toHaveLength(0);

    await store.patchTier('t', { name: 'VIP' });
    await store.patchPromo('p', { active: false });
    await store.patchOrder(db.manager, 'o', { paidAt: NOW });
    await store.patchPayout(db.manager, EVENT, { status: 'paid' });
    expect(db.callsOf('update')).toHaveLength(4);

    await store.deleteTier('t');
    await store.deletePromo('p');
    expect(db.callsOf('delete')).toHaveLength(2);
  });

  it('tierSold maps bigint strings per tier', async () => {
    const db = fakeDb();
    const store = new TicketStore(db.dataSource);
    db.queue('query', [
      { tier_id: 'a', sold: '4' },
      { tier_id: 'b', sold: '0' },
    ]);
    const sold = await store.tierSold(EVENT, NOW);
    expect([...sold.entries()]).toEqual([
      ['a', 4],
      ['b', 0],
    ]);
    expect(db.queryParams(0)[2]).toBe(NOW);
  });

  it('promoUses reads totals and survives an empty result', async () => {
    const db = fakeDb();
    const store = new TicketStore(db.dataSource);
    expect(await store.promoUses('p', null, NOW)).toEqual({ total: 0, byUser: 0 });
    db.queue('query', [{ total: '5', by_user: '1' }]);
    expect(await store.promoUses('p', USER, NOW, db.manager)).toEqual({ total: 5, byUser: 1 });
    expect(db.queryParams(1)[1]).toBe(USER);
    await store.recountPromo('p', db.manager);
    expect(db.queryParams(2)[0]).toBe('p');
  });

  it('insertOrder saves the order then its lines under the saved id', async () => {
    const db = fakeDb();
    const store = new TicketStore(db.dataSource);
    db.queue('save', { id: 'order-1' });
    const saved = await store.insertOrder(
      db.manager,
      {
        eventId: EVENT,
        buyerUserId: USER,
        currency: 'EUR',
        region: 'DE',
        quantity: 2,
        subtotalMinor: '2000',
        discountMinor: '0',
        serviceFeeMinor: '100',
        totalMinor: '2100',
        feeExempt: false,
        feeScheduleId: null,
        promoCodeId: null,
        promoCode: null,
        holdExpiresAt: NOW,
      },
      [
        {
          tierId: 't',
          tierName: 'GA',
          quantity: 2,
          unitPriceMinor: '1000',
          earlyBird: false,
          lineMinor: '2000',
        },
      ],
    );
    expect(saved).toEqual({ id: 'order-1' });
    const lines = db.callsOf('save', 'TicketOrderLineRow')[0]?.args[0] as { orderId: string }[];
    expect(lines.map((l) => l.orderId)).toEqual(['order-1']);
  });

  it('order reads, locks and lists', async () => {
    const db = fakeDb();
    const store = new TicketStore(db.dataSource);
    expect(await store.findOrder('o')).toBeNull();
    expect(await store.findOrderByTransaction('tx', db.manager)).toBeNull();
    db.queue('getOne', { id: 'locked' }, { eventId: EVENT });
    expect(await store.findOrderForUpdate(db.manager, 'o')).toEqual({ id: 'locked' });
    expect(await store.findPayoutForUpdate(db.manager, EVENT)).toEqual({ eventId: EVENT });
    expect(db.callsOf('qb.setLock').map((c) => c.args[0])).toEqual([
      'pessimistic_write',
      'pessimistic_write',
    ]);
    expect(await store.findPayout(EVENT)).toBeNull();

    await store.linesOf('o');
    expect(await store.linesOfMany([])).toEqual([]);
    await store.linesOfMany(['o']);
    await store.transitionsOf('o');
    await store.ordersFor(EVENT);
    await store.ordersForBuyer(USER);
    const takes = db.callsOf('find').map((c) => (c.args[0] as { take?: number }).take);
    expect(takes).toEqual([undefined, undefined, undefined, 200, 100]);

    db.queue('getMany', [{ id: 'lapsed' }], [{ eventId: 'due' }]);
    expect(await store.lapsedHolds(NOW, 10)).toEqual([{ id: 'lapsed' }]);
    expect(await store.duePayouts(NOW, 10)).toEqual([{ eventId: 'due' }]);
  });

  it('transitionOrder writes the status and the transition from the old status', async () => {
    const db = fakeDb();
    const store = new TicketStore(db.dataSource);
    const order = { id: 'o', status: 'pending' } as TicketOrderRow;
    await store.transitionOrder(db.manager, order, 'paid', 'system', null, 'payment_succeeded', {
      paidAt: NOW,
    });
    expect(db.callsOf('update')[0]?.args).toEqual([{ id: 'o' }, { paidAt: NOW, status: 'paid' }]);
    expect(db.callsOf('save', 'TicketOrderTransitionRow')[0]?.args[0]).toMatchObject({
      orderId: 'o',
      fromStatus: 'pending',
      toStatus: 'paid',
      actorType: 'system',
      reason: 'payment_succeeded',
    });
    // The patch defaults to none.
    await store.transitionOrder(db.manager, order, 'cancelled', 'system', null, 'hold_lapsed');
    expect(db.callsOf('update')[1]?.args[1]).toEqual({ status: 'cancelled' });
  });

  it('admin list adds only the filters it was given', async () => {
    const db = fakeDb();
    const store = new TicketStore(db.dataSource);
    await store.adminList({ limit: 10, offset: 0 });
    await store.adminList({ statuses: [], limit: 10, offset: 0 });
    expect(db.callsOf('qb.andWhere')).toHaveLength(0);
    db.queue('getManyAndCount', [[{ id: 'o' }], 1]);
    expect(
      await store.adminList({
        eventId: EVENT,
        buyerUserId: USER,
        statuses: ['paid'],
        limit: 10,
        offset: 0,
      }),
    ).toEqual({ items: [{ id: 'o' }], total: 1 });
    expect(db.callsOf('qb.andWhere')).toHaveLength(3);
  });

  it('settled tickets, proceeds and payouts', async () => {
    const db = fakeDb();
    const store = new TicketStore(db.dataSource);
    expect(await store.settledTicketsFor(EVENT, USER)).toBe(0);
    db.queue('query', [{ total: '3' }]);
    expect(await store.settledTicketsFor(EVENT, USER, db.manager)).toBe(3);

    expect(await store.proceedsFor(EVENT)).toEqual({ proceeds: 0, currency: null });
    db.queue(
      'query',
      [{ proceeds: '-50', currency: 'EUR' }],
      [{ proceeds: '900', currency: 'EUR' }],
    );
    expect(await store.proceedsFor(EVENT)).toEqual({ proceeds: 0, currency: 'EUR' });
    expect(await store.proceedsFor(EVENT)).toEqual({ proceeds: 900, currency: 'EUR' });

    await store.openPayout(db.manager, {
      eventId: EVENT,
      organizerUserId: USER,
      currency: 'EUR',
      payoutDueAt: NOW,
    });
    expect(db.queryParams(5)).toEqual([EVENT, USER, 'EUR', NOW]);
  });

  it('detach counts the orders and payouts it detached', async () => {
    const db = fakeDb();
    const store = new TicketStore(db.dataSource);
    db.queue('query', [{ n: '2' }], [{ n: '1' }]);
    expect(await store.detach(USER)).toEqual({ orders: 2, payouts: 1 });
    expect(db.callsOf('query')).toHaveLength(5);
    expect(await store.detach(USER)).toEqual({ orders: 0, payouts: 0 });
  });

  it('transaction delegates to the data source', async () => {
    const db = fakeDb();
    const store = new TicketStore(db.dataSource);
    expect(await store.transaction(async () => 'done')).toBe('done');
    await store.insertTier({
      eventId: EVENT,
      name: 'GA',
      description: null,
      currency: 'EUR',
      priceMinor: '1000',
      earlyBirdPriceMinor: null,
      earlyBirdUntil: null,
      quantity: null,
      maxPerOrder: 4,
      salesStartAt: null,
      salesEndAt: null,
      position: 0,
      status: 'on_sale',
      createdBy: USER,
    });
    expect(db.callsOf('save', 'TicketTierRow')).toHaveLength(1);
  });
});
