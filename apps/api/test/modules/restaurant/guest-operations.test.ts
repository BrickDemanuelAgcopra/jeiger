/**
 * Everything around the Guest Manager's floor (P97b · `RST-2`; ADR-131), against
 * the restaurant harness: to-go orders, two-way texting, the settings and the
 * auto-remove of a no-show, the guestbook's gates and visit notes, the POS port,
 * and the full kiosk (languages, requests, host sync, email capture, the
 * per-request `can('kiosk')`).
 *
 * The SQL the guestbook, the visits, the calendar and the daily report run is
 * only a real database's to prove — `restaurant.integration.test.ts` does, over
 * rows P97a's floor wrote.
 */

import { describe, expect, it, vi, type Mock } from 'vitest';

import type { PosAdapter } from '../../../src/modules/restaurant/guest-manager/pos.port.js';
import {
  BUSINESS,
  GUEST,
  HOST,
  MAIN_AREA,
  NOW,
  at,
  harness,
  type Harness,
} from './support/restaurant-suite-harness.js';

const OTHER_BUSINESS = '99999999-9999-4999-8999-999999999999';
const PHONE = '+447700900777';

/** A confirmed booking taken by phone for 19:00 tomorrow. */
async function booking(h: Harness, overrides: Record<string, unknown> = {}) {
  return h.reservations.hostCreate(
    BUSINESS,
    {
      startsAt: at('19:00').toISOString(),
      partySize: 2,
      areaId: null,
      guaranteeArea: false,
      guestName: 'Grace',
      phone: PHONE,
      email: null,
      specialRequests: null,
      ...overrides,
    },
    HOST,
    NOW,
  );
}

async function floorWithTables(h: Harness, labels: readonly string[]) {
  const plan = await h.floor.createPlan(BUSINESS, { name: 'Main', width: 1000, height: 600 }, HOST);
  const tables = [];
  for (const label of labels) {
    // oxlint-disable-next-line no-await-in-loop -- a handful of tables, in order.
    const created = await h.floor.createTable(BUSINESS, {
      floorPlanId: plan.id,
      label,
      maxCovers: label === 'Big' ? 8 : 4,
      shape: 'square',
      x: 0,
      y: 0,
      width: 60,
      height: 60,
      areaId: MAIN_AREA,
    });
    tables.push(created);
  }
  return { plan, tables };
}

function lapse(h: Harness): void {
  (h.capabilities.assertGuestManager as Mock).mockRejectedValue(
    Object.assign(new Error('no add-on'), { reason: 'not_eligible' }),
  );
}

/* ------------------------------------------------------------------- to-go */

describe('to-go orders', () => {
  it('takes an order, texts "ready" once, and moves only where the machine allows', async () => {
    const h = harness();
    const order = await h.toGo.create(
      BUSINESS,
      {
        guestName: 'Ada',
        phone: PHONE,
        items: '2 × fish and chips',
        pickupAt: at('18:30').toISOString(),
      },
      HOST,
    );
    expect(order).toMatchObject({ status: 'placed', guestPhone: PHONE, readyAt: null });

    const ready = await h.toGo.act(BUSINESS, order.id, { action: 'ready' }, at('18:20'));
    expect(ready).toMatchObject({ status: 'ready', readyAt: at('18:20').toISOString() });
    expect(h.sent()).toEqual([
      expect.objectContaining({
        key: 'business.to_go_ready',
        variables: { businessName: 'The Old Hall', guestName: 'Ada' },
        recipients: [{ phone: PHONE }],
      }),
    ]);
    // The engine is idempotent on this key: one order, one "ready".
    expect(h.notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: `to-go-ready:${order.id}` }),
    );

    const collected = await h.toGo.act(BUSINESS, order.id, { action: 'pick_up' }, at('18:35'));
    expect(collected).toMatchObject({ status: 'picked_up', closedAt: at('18:35').toISOString() });
    await expect(
      h.toGo.act(BUSINESS, order.id, { action: 'cancel' }, at('18:40')),
    ).rejects.toMatchObject({ reason: 'invalid_transition' });
    await expect(h.toGo.act(OTHER_BUSINESS, order.id, { action: 'cancel' })).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('lists one local day by pickup, and an order with no number is never texted', async () => {
    const h = harness();
    await h.toGo.create(
      BUSINESS,
      { guestName: 'Late', items: 'Soup', pickupAt: at('21:00').toISOString() },
      HOST,
    );
    const early = await h.toGo.create(
      BUSINESS,
      { guestName: 'Early', items: 'Bread', pickupAt: at('12:00').toISOString() },
      HOST,
    );
    await h.toGo.create(
      BUSINESS,
      {
        guestName: 'Next day',
        items: 'Pie',
        pickupAt: new Date(at('12:00').getTime() + 86_400_000).toISOString(),
      },
      HOST,
    );
    const day = await h.toGo.list(BUSINESS, { date: '2026-06-16' }, NOW);
    expect(day.map((order) => order.guestName)).toEqual(['Early', 'Late']);
    expect(await h.toGo.list(BUSINESS, { date: '2026-06-16', status: 'ready' }, NOW)).toEqual([]);

    await h.toGo.act(BUSINESS, early.id, { action: 'ready' });
    expect(h.sent()).toEqual([]);
  });

  it('takes an order only with the add-on, and still moves one along without it', async () => {
    const h = harness();
    const order = await h.toGo.create(
      BUSINESS,
      { guestName: 'Ada', items: 'Tea', pickupAt: at('18:00').toISOString() },
      HOST,
    );
    lapse(h);
    await expect(
      h.toGo.create(
        BUSINESS,
        { guestName: 'Bo', items: 'Tea', pickupAt: at('18:00').toISOString() },
        HOST,
      ),
    ).rejects.toMatchObject({ reason: 'not_eligible' });
    await expect(h.toGo.act(BUSINESS, order.id, { action: 'pick_up' })).resolves.toMatchObject({
      status: 'picked_up',
    });
  });

  it('refuses a listing with no time zone rather than guessing a day', async () => {
    const h = harness({ timezone: null });
    await expect(h.toGo.list(BUSINESS, {}, NOW)).rejects.toMatchObject({ reason: 'no_timezone' });
  });
});

/* ------------------------------------------------------------------ texting */

describe('two-way texting', () => {
  it('texts a booking’s number, and a reply joins the same thread once', async () => {
    const h = harness();
    const reservation = await booking(h);
    const text = await h.texts.send(
      BUSINESS,
      { subjectType: 'reservation', subjectId: reservation.id, body: 'Running 10 min late?' },
      HOST,
      at('18:55'),
    );
    expect(text).toMatchObject({ direction: 'out', sentBy: HOST, body: 'Running 10 min late?' });
    expect(h.sent().at(-1)).toEqual({
      key: 'business.guest_text',
      variables: { businessName: 'The Old Hall', body: 'Running 10 min late?' },
      recipients: [{ phone: PHONE }],
    });

    const reply = {
      from: PHONE,
      body: ' Five minutes away! ',
      providerMessageId: 'SM1',
      receivedAt: at('18:57'),
    };
    await expect(h.inbound.dispatch(reply)).resolves.toBe('restaurant.guest_texts');
    // Telnyx redelivers: the same message is claimed again and lands once.
    await expect(h.inbound.dispatch(reply)).resolves.toBe('restaurant.guest_texts');
    const thread = await h.texts.thread(BUSINESS, {
      subjectType: 'reservation',
      subjectId: reservation.id,
    });
    expect(thread.map((row) => [row.direction, row.body, row.sentBy])).toEqual([
      ['out', 'Running 10 min late?', HOST],
      ['in', 'Five minutes away!', null],
    ]);
  });

  it('drops a reply nobody texted, one outside the window, and an empty one', async () => {
    const h = harness();
    const reservation = await booking(h);
    await h.texts.send(
      BUSINESS,
      { subjectType: 'reservation', subjectId: reservation.id, body: 'Hello' },
      HOST,
      at('10:00'),
    );
    const base = { body: 'hi', receivedAt: at('11:00') };
    await expect(
      h.inbound.dispatch({ ...base, from: '+447700900111', providerMessageId: 'SM2' }),
    ).resolves.toBeNull();
    await expect(
      h.inbound.dispatch({
        ...base,
        from: PHONE,
        providerMessageId: 'SM3',
        receivedAt: new Date(at('10:00').getTime() + 25 * 3_600_000),
      }),
    ).resolves.toBeNull();
    await expect(
      h.inbound.dispatch({ ...base, from: PHONE, body: '   ', providerMessageId: 'SM4' }),
    ).resolves.toBeNull();
  });

  it('refuses no number, another business’s booking, a closed window and the daily cap', async () => {
    const h = harness({
      config: { 'guest_manager.texting': { windowHours: 12, replyWindowHours: 24, dailyCap: 1 } },
    });
    const silent = await booking(h, { phone: null });
    await expect(
      h.texts.send(
        BUSINESS,
        { subjectType: 'reservation', subjectId: silent.id, body: 'Hi' },
        HOST,
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'no_phone' });
    const reservation = await booking(h);
    await expect(
      h.texts.send(
        OTHER_BUSINESS,
        { subjectType: 'reservation', subjectId: reservation.id, body: 'Hi' },
        HOST,
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'not_found' });

    await h.texts.send(
      BUSINESS,
      { subjectType: 'reservation', subjectId: reservation.id, body: 'One' },
      HOST,
      NOW,
    );
    await expect(
      h.texts.send(
        BUSINESS,
        { subjectType: 'reservation', subjectId: reservation.id, body: 'Two' },
        HOST,
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'text_limit', details: { dailyCap: 1 } });
    expect(h.store.locks).toContain(`texting:${BUSINESS}`);

    const cancelled = await h.reservations.hostAction(
      BUSINESS,
      reservation.id,
      'cancel',
      null,
      HOST,
      NOW,
    );
    expect(cancelled.status).toBe('cancelled');
    const tomorrow = new Date(NOW.getTime() + 13 * 3_600_000);
    await expect(
      h.texts.send(
        BUSINESS,
        { subjectType: 'reservation', subjectId: reservation.id, body: 'Late' },
        HOST,
        tomorrow,
      ),
    ).rejects.toMatchObject({ reason: 'text_window_closed' });
  });

  it('never shows a text the engine would not take', async () => {
    const h = harness();
    const reservation = await booking(h);
    h.notifications.trigger.mockRejectedValueOnce(new Error('redis down'));
    await expect(
      h.texts.send(
        BUSINESS,
        { subjectType: 'reservation', subjectId: reservation.id, body: 'Hi' },
        HOST,
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'unconfigured' });
    expect(h.operationsStore.texts).toEqual([]);
  });

  it('texts a kiosk party in the language it chose, and only with the add-on', async () => {
    const h = harness();
    const { kiosk } = await h.kiosks.create(
      BUSINESS,
      { name: 'Door', locale: 'en', languages: ['es'] },
      HOST,
    );
    const joined = await h.kiosks.joinWaitlist(
      h.store.kiosks.get(kiosk.id) as never,
      { partySize: 2, guestName: 'Lucía', phone: PHONE, locale: 'es' },
      {},
      NOW,
    );
    h.notifications.trigger.mockClear();
    await h.texts.send(
      BUSINESS,
      { subjectType: 'waitlist', subjectId: joined.partyId, body: 'Su mesa está lista' },
      HOST,
      NOW,
    );
    expect(h.sent()[0]?.recipients).toEqual([{ phone: PHONE, locale: 'es' }]);

    lapse(h);
    await expect(
      h.texts.send(
        BUSINESS,
        { subjectType: 'waitlist', subjectId: joined.partyId, body: 'Hola' },
        HOST,
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'not_eligible' });
    // Reading a thread is never gated.
    await expect(
      h.texts.thread(BUSINESS, { subjectType: 'waitlist', subjectId: joined.partyId }),
    ).resolves.toHaveLength(1);
  });
});

/* ------------------------------------------- settings and auto-remove (q534) */

describe('the Guest Manager’s settings and auto-remove of a no-show', () => {
  it('defaults to off and none, and refuses less than the grace or an unknown POS', async () => {
    const h = harness();
    await expect(h.guestManagerSettings.get(BUSINESS)).resolves.toEqual({
      autoNoShowMinutes: null,
      posProvider: 'none',
    });
    await expect(
      h.guestManagerSettings.put(BUSINESS, { autoNoShowMinutes: 10, posProvider: 'none' }, HOST),
    ).rejects.toMatchObject({
      reason: 'invalid',
      details: { field: 'autoNoShowMinutes', min: 15 },
    });
    await expect(
      h.guestManagerSettings.put(BUSINESS, { autoNoShowMinutes: 30, posProvider: 'toast' }, HOST),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'posProvider' } });
    await expect(
      h.guestManagerSettings.put(BUSINESS, { autoNoShowMinutes: 30, posProvider: 'none' }, HOST),
    ).resolves.toEqual({ autoNoShowMinutes: 30, posProvider: 'none' });
    lapse(h);
    await expect(
      h.guestManagerSettings.put(BUSINESS, { autoNoShowMinutes: null, posProvider: 'none' }, HOST),
    ).rejects.toMatchObject({ reason: 'not_eligible' });
  });

  it('reads the rules the write holds itself to, so a form built from them is accepted (P97d)', async () => {
    const h = harness();
    const rules = await h.guestManagerSettings.rules();
    expect(rules).toEqual({
      noShowGraceMinutes: 15,
      posProviders: ['none'],
      texting: { windowHours: 12, replyWindowHours: 24, dailyCap: 200 },
    });
    // The earliest minute the rules name is accepted, one sooner is not; every POS offered is.
    for (const posProvider of rules.posProviders) {
      // oxlint-disable-next-line no-await-in-loop -- writes to one row, one after another.
      await expect(
        h.guestManagerSettings.put(
          BUSINESS,
          { autoNoShowMinutes: rules.noShowGraceMinutes, posProvider },
          HOST,
        ),
      ).resolves.toMatchObject({ autoNoShowMinutes: rules.noShowGraceMinutes, posProvider });
    }
    await expect(
      h.guestManagerSettings.put(
        BUSINESS,
        { autoNoShowMinutes: rules.noShowGraceMinutes - 1, posProvider: 'none' },
        HOST,
      ),
    ).rejects.toMatchObject({ details: { field: 'autoNoShowMinutes' } });
  });

  it('marks a confirmed booking a no-show through the host’s own path — never an arrived one', async () => {
    const h = harness();
    await h.guestManagerSettings.put(
      BUSINESS,
      { autoNoShowMinutes: 30, posProvider: 'none' },
      HOST,
    );
    const absent = await booking(h);
    const here = await booking(h, { startsAt: at('19:15').toISOString(), guestName: 'Here' });
    await h.reservations.hostAction(BUSINESS, here.id, 'arrive', null, HOST, at('19:10'));

    await expect(h.guestManagerSettings.autoRemoveNoShows(at('19:29'), 50)).resolves.toBe(0);
    h.notifications.trigger.mockClear();
    await expect(h.guestManagerSettings.autoRemoveNoShows(at('19:30'), 50)).resolves.toBe(1);

    expect(h.store.reservations.get(absent.id)).toMatchObject({
      status: 'no_show',
      closedAt: at('19:30'),
    });
    expect(h.store.reservations.get(here.id)?.status).toBe('arrived');
    expect(h.sent().map((sent) => sent.key)).toEqual(['business.reservation_update']);
    const event = h.bus.publish.mock.calls.at(-1)?.[0] as {
      actor: { type: string };
      payload: { change: string };
    };
    expect(event).toMatchObject({ actor: { type: 'system' }, payload: { change: 'no_show' } });
    // A second run finds nothing left to do.
    await expect(h.guestManagerSettings.autoRemoveNoShows(at('20:00'), 50)).resolves.toBe(0);
  });

  it('stops when the owner’s add-on lapses, and never runs where it is off', async () => {
    const h = harness();
    const first = await booking(h);
    await expect(h.guestManagerSettings.autoRemoveNoShows(at('23:00'), 50)).resolves.toBe(0);
    await h.guestManagerSettings.put(
      BUSINESS,
      { autoNoShowMinutes: 30, posProvider: 'none' },
      HOST,
    );
    lapse(h);
    await expect(h.guestManagerSettings.autoRemoveNoShows(at('23:00'), 50)).resolves.toBe(0);
    expect(h.store.reservations.get(first.id)?.status).toBe('confirmed');
  });
});

/* ---------------------------------------------------------------- guestbook */

describe('the guestbook’s gates and visit notes', () => {
  it('writes a visit note on a seating with the add-on, and refuses without it', async () => {
    const h = harness({ frontOfHouse: [HOST] });
    const { tables } = await floorWithTables(h, ['T1']);
    const seating = await h.seating.seat(
      BUSINESS,
      { tableIds: [tables[0]?.id], party: { kind: 'walk_in', partySize: 2 } },
      HOST,
      NOW,
    );
    await expect(
      h.guestbook.setVisitNote(BUSINESS, seating.id, { note: 'Anniversary — dessert on us' }),
    ).resolves.toMatchObject({ id: seating.id, visitNote: 'Anniversary — dessert on us' });
    expect(h.floorStore.seatings.get(seating.id)?.visitNote).toBe('Anniversary — dessert on us');
    await expect(
      h.guestbook.setVisitNote(OTHER_BUSINESS, seating.id, { note: 'x' }),
    ).rejects.toMatchObject({ reason: 'not_found' });

    lapse(h);
    await expect(
      h.guestbook.setVisitNote(BUSINESS, seating.id, { note: null }),
    ).rejects.toMatchObject({ reason: 'not_eligible' });
  });

  it('asks for the add-on before it looks for the guest, and refuses a malformed id', async () => {
    const h = harness();
    lapse(h);
    await expect(
      h.guestbook.saveProfile(BUSINESS, 'a'.repeat(32), { tags: ['VIP'] }, HOST),
    ).rejects.toMatchObject({ reason: 'not_eligible' });
    await expect(
      h.guestbook.captureEmail(
        BUSINESS,
        'a'.repeat(32),
        { email: 'ada@example.test', consent: true },
        HOST,
      ),
    ).rejects.toMatchObject({ reason: 'not_eligible' });
    await expect(
      h.guestbook.captureEmail(BUSINESS, 'x', { email: 'ada@example.test', consent: false }, HOST),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });
});

/* ---------------------------------------------------------------------- POS */

describe('the POS port', () => {
  it('ships `none`, offers only what is registered and enabled, and tells the chosen till', async () => {
    const h = harness({
      frontOfHouse: [HOST],
      config: { 'guest_manager.pos_providers': ['none', 'spy', 'ghost'] },
    });
    await expect(h.pos.available()).resolves.toEqual(['none']);
    const spy: PosAdapter = { key: 'spy', seatingChanged: vi.fn(async () => undefined) };
    h.pos.register(spy);
    expect(() => h.pos.register({ ...spy })).toThrow(/already registered/u);
    await expect(h.pos.available()).resolves.toEqual(['none', 'spy']);

    const { tables } = await floorWithTables(h, ['T1']);
    // Nothing chosen: `none`, and nobody hears anything.
    const first = await h.seating.seat(
      BUSINESS,
      { tableIds: [tables[0]?.id], party: { kind: 'walk_in', partySize: 2 } },
      HOST,
      NOW,
    );
    expect(spy.seatingChanged).not.toHaveBeenCalled();
    await h.seating.clear(BUSINESS, first.id, { nextStatus: 'available' }, HOST, NOW);

    await h.guestManagerSettings.put(
      BUSINESS,
      { autoNoShowMinutes: null, posProvider: 'spy' },
      HOST,
    );
    const seating = await h.seating.seat(
      BUSINESS,
      { tableIds: [tables[0]?.id], party: { kind: 'walk_in', partySize: 3 } },
      HOST,
      at('12:00'),
    );
    await h.seating.clear(BUSINESS, seating.id, {}, HOST, at('13:00'));
    expect((spy.seatingChanged as Mock).mock.calls.map(([event]) => event)).toEqual([
      {
        businessId: BUSINESS,
        seatingId: seating.id,
        change: 'opened',
        partyKind: 'walk_in',
        partySize: 3,
        tableIds: [tables[0]?.id],
        at: at('12:00').toISOString(),
      },
      expect.objectContaining({ change: 'cleared', at: at('13:00').toISOString() }),
    ]);
  });

  it('keeps the seating when a till fails, and tells nobody once the operator disables it', async () => {
    const h = harness({
      frontOfHouse: [HOST],
      config: { 'guest_manager.pos_providers': ['none', 'broken'] },
    });
    const broken: PosAdapter = {
      key: 'broken',
      seatingChanged: vi.fn(async () => {
        throw new Error('till offline');
      }),
    };
    h.pos.register(broken);
    await h.guestManagerSettings.put(
      BUSINESS,
      { autoNoShowMinutes: null, posProvider: 'broken' },
      HOST,
    );
    const { tables } = await floorWithTables(h, ['T1']);
    const seating = await h.seating.seat(
      BUSINESS,
      { tableIds: [tables[0]?.id], party: { kind: 'walk_in', partySize: 2 } },
      HOST,
      NOW,
    );
    expect(seating.clearedAt).toBeNull();
    expect(broken.seatingChanged).toHaveBeenCalledTimes(1);

    h.config['guest_manager.pos_providers'] = ['none'];
    await h.seating.clear(BUSINESS, seating.id, {}, HOST, NOW);
    expect(broken.seatingChanged).toHaveBeenCalledTimes(1);
  });
});

/* -------------------------------------------------------------- the kiosk */

async function device(h: Harness, languages: string[] = ['es', 'fr']) {
  const { kiosk } = await h.kiosks.create(
    BUSINESS,
    { name: 'Door', locale: 'en', languages },
    HOST,
  );
  return h.store.kiosks.get(kiosk.id) as never;
}

describe('the full kiosk', () => {
  it('offers its languages and request options, and the floor as counts only', async () => {
    const h = harness({ frontOfHouse: [HOST] });
    const kiosk = await device(h);
    await expect(h.kiosks.session(kiosk, {}, NOW)).resolves.toMatchObject({
      locale: 'en',
      languages: ['en', 'es', 'fr'],
      requestOptions: ['high_chair', 'booster_seat', 'wheelchair_access', 'outdoor_seating'],
      floor: null,
    });

    const { tables } = await floorWithTables(h, ['T1', 'T2', 'Big', 'T4']);
    const [t1, t2, big, t4] = tables;
    const evening = at('18:45');
    await h.seating.seat(
      BUSINESS,
      { tableIds: [t1?.id], party: { kind: 'walk_in', partySize: 2 } },
      HOST,
      evening,
    );
    await h.seating.tableAction(BUSINESS, t2?.id as string, { action: 'block' }, evening);
    // T4 is set aside for 19:00, inside the 30-minute horizon; Big for 21:00, well after it.
    const soon = await booking(h);
    await h.seating.assign(
      BUSINESS,
      { subjectType: 'reservation', subjectId: soon.id, tableIds: [t4?.id] },
      HOST,
      NOW,
    );
    const later = await booking(h, { startsAt: at('21:00').toISOString(), partySize: 6 });
    await h.seating.assign(
      BUSINESS,
      { subjectType: 'reservation', subjectId: later.id, tableIds: [big?.id] },
      HOST,
      NOW,
    );

    const session = await h.kiosks.session(kiosk, {}, evening);
    expect(session.floor).toEqual({ tablesFree: 1, largestFreeCovers: 8 });
    expect(JSON.stringify(session)).not.toContain('Grace');
  });

  it('joins in the guest’s language with their requests, and refuses one it does not offer', async () => {
    const h = harness();
    const kiosk = await device(h);
    const joined = await h.kiosks.joinWaitlist(
      kiosk,
      {
        partySize: 3,
        guestName: 'Lucía',
        phone: PHONE,
        locale: 'es',
        requests: ['high_chair', 'outdoor_seating'],
      },
      {},
      NOW,
    );
    const party = h.store.parties.get(joined.partyId);
    expect(party).toMatchObject({
      locale: 'es',
      requests: ['high_chair', 'outdoor_seating'],
      source: 'kiosk',
    });
    expect(h.sent()[0]).toMatchObject({
      key: 'business.waitlist_joined',
      recipients: [{ phone: PHONE, locale: 'es' }],
    });
    const [line] = await h.waitlist.listForBusiness(BUSINESS, NOW);
    expect(line?.requests).toEqual(['high_chair', 'outdoor_seating']);

    await expect(
      h.kiosks.joinWaitlist(kiosk, { partySize: 2, guestName: 'Hans', locale: 'de' }, {}, NOW),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'locale' } });
    await expect(
      h.kiosks.joinWaitlist(
        kiosk,
        { partySize: 2, guestName: 'Hans', requests: ['champagne'] },
        {},
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'requests' } });
  });

  it('keeps an address only with consent and a number (email capture)', async () => {
    const h = harness();
    const kiosk = await device(h);
    await expect(
      h.kiosks.joinWaitlist(
        kiosk,
        { partySize: 2, guestName: 'Ada', phone: PHONE, email: 'ada@example.test' },
        {},
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'email' } });
    await expect(
      h.kiosks.joinWaitlist(
        kiosk,
        { partySize: 2, guestName: 'Ada', email: 'ada@example.test', emailConsent: true },
        {},
        NOW,
      ),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'email' } });

    await h.kiosks.joinWaitlist(
      kiosk,
      {
        partySize: 2,
        guestName: 'Ada',
        phone: PHONE,
        email: 'ada@example.test',
        emailConsent: true,
      },
      {},
      NOW,
    );
    const [profile] = [...h.operationsStore.profiles.values()];
    expect(profile).toMatchObject({ businessId: BUSINESS, emailConsentAt: NOW });
    expect(profile?.emailEncrypted?.toString()).toBe('restaurant_guests.email:ada@example.test');
  });

  it('shows a kiosk party its place and when the host calls it — no name, no number', async () => {
    const h = harness();
    const kiosk = await device(h);
    const first = await h.kiosks.joinWaitlist(
      kiosk,
      { partySize: 2, guestName: 'Ada', phone: PHONE },
      {},
      NOW,
    );
    // A minute later: two parties joining at one instant are ordered by id.
    const second = await h.kiosks.joinWaitlist(
      kiosk,
      { partySize: 2, guestName: 'Bo' },
      {},
      new Date(NOW.getTime() + 60_000),
    );
    await expect(h.kiosks.partyStatus(kiosk, second.partyId, {}, NOW)).resolves.toMatchObject({
      status: 'waiting',
      position: 2,
      tableReady: false,
    });
    await h.waitlist.hostAction(BUSINESS, first.partyId, 'notify', HOST, NOW);
    const called = await h.kiosks.partyStatus(kiosk, first.partyId, {}, NOW);
    expect(called).toMatchObject({ status: 'notified', position: null, tableReady: true });
    expect(JSON.stringify(called)).not.toMatch(/Ada|\+447700/u);

    const app = await h.waitlist.join(
      { userId: GUEST, flags: {}, source: 'app', actor: { type: 'user', id: GUEST } },
      BUSINESS,
      { partySize: 2, guestName: 'Cy' },
      NOW,
    );
    await expect(h.kiosks.partyStatus(kiosk, app.party.id, {}, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('adds requests made at check-in to the booking’s', async () => {
    const h = harness();
    const kiosk = await device(h);
    const reservation = await booking(h);
    await expect(
      h.kiosks.checkIn(
        kiosk,
        { code: reservation.code, requests: ['high_chair'] },
        {},
        at('18:45'),
      ),
    ).resolves.toMatchObject({ status: 'arrived' });
    await h.kiosks.checkIn(
      kiosk,
      { code: reservation.code, requests: ['high_chair', 'wheelchair_access'] },
      {},
      at('18:46'),
    );
    const read = await h.reservations.getForBusiness(BUSINESS, reservation.id);
    expect(read.guestRequests).toEqual(['high_chair', 'wheelchair_access']);
    await expect(
      h.kiosks.checkIn(kiosk, { code: reservation.code, requests: ['pony'] }, {}, at('18:47')),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it("re-asks `can('kiosk')` on every route — a tablet outlives a plan", async () => {
    const h = harness();
    const kiosk = await device(h);
    const joined = await h.kiosks.joinWaitlist(kiosk, { partySize: 2, guestName: 'Ada' }, {}, NOW);
    const reservation = await booking(h);
    (h.capabilities.allows as Mock).mockImplementation(
      async (_facts: unknown, key: string) => key !== 'kiosk',
    );
    await expect(h.kiosks.session(kiosk, {}, NOW)).rejects.toMatchObject({
      reason: 'not_eligible',
    });
    await expect(
      h.kiosks.joinWaitlist(kiosk, { partySize: 2, guestName: 'Bo' }, {}, NOW),
    ).rejects.toMatchObject({ reason: 'not_eligible' });
    await expect(h.kiosks.partyStatus(kiosk, joined.partyId, {}, NOW)).rejects.toMatchObject({
      reason: 'not_eligible',
    });
    await expect(
      h.kiosks.checkIn(kiosk, { code: reservation.code }, {}, at('18:45')),
    ).rejects.toMatchObject({ reason: 'not_eligible' });
  });

  it('refuses a language listed twice, or the kiosk’s own again', async () => {
    const h = harness();
    await expect(
      h.kiosks.create(BUSINESS, { name: 'Door', locale: 'en', languages: ['en'] }, HOST),
    ).rejects.toMatchObject({ reason: 'invalid', details: { field: 'languages' } });
    await expect(
      h.kiosks.create(BUSINESS, { name: 'Door', locale: 'en', languages: ['es', 'es'] }, HOST),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });
});
