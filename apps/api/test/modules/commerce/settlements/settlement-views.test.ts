/**
 * The ways a settlement is read (P77 · `CS-8`; ADR-085) — the payer's, the
 * organizer's, the venue's and finance's — plus the controllers that answer
 * them, the data-rights contributor, and the corners of the announcer and the
 * queue `settlements.test.ts` leaves: who is told what, and what a port that
 * fails costs (a label, never a row).
 */

import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { SettlementAnnouncer } from '../../../../src/modules/commerce/settlements/settlement-announcer.js';
import { SettlementDataRightsContributor } from '../../../../src/modules/commerce/settlements/settlement-data-rights.contributor.js';
import {
  SettlementProcessor,
  SettlementSweepScheduler,
} from '../../../../src/modules/commerce/settlements/settlement.jobs.js';
import { SettlementEventListener } from '../../../../src/modules/commerce/settlements/settlement.listener.js';
import {
  SettlementViewsService,
  collectedOf,
} from '../../../../src/modules/commerce/settlements/settlement-views.service.js';
import {
  AdminSettlementsController,
  BusinessSettlementsController,
  EventSettlementController,
  MeSettlementsController,
  PayLinkController,
} from '../../../../src/modules/commerce/settlements/settlements.controller.js';
import { SettlementRejectedError } from '../../../../src/modules/commerce/settlements/settlement.service.js';
import type { Principal } from '../../../../src/modules/identity/identity.types.js';
import { ADMIN, FakeConfigStore } from '../support/commerce-fakes.js';
import {
  CHARGE_A,
  CHARGE_B,
  EVENT,
  FakeBusinesses,
  FakeCostShare,
  FakeLedger,
  FakeSettlementStore,
  ORGANIZER,
  PARTICIPANT,
  PAYER,
  SETTLEMENT,
  T0,
  VENUE,
  at,
  chargeRow,
  settlementRow,
  termsOf,
} from './settlement-fakes.js';

function build() {
  const store = new FakeSettlementStore();
  const ledger = new FakeLedger();
  const businesses = new FakeBusinesses();
  const costShare = new FakeCostShare();
  const views = new SettlementViewsService(
    store as never,
    ledger as never,
    businesses as never,
    costShare as never,
  );
  return { views, store, ledger, businesses, costShare };
}

describe('collectedOf', () => {
  it('counts paid, partially refunded, disputed and refunded shares less their refunds', () => {
    expect(
      collectedOf([
        chargeRow({ status: 'paid' }),
        chargeRow({ status: 'partially_refunded', refundedAmount: '1000' }),
        chargeRow({ status: 'refunded', refundedAmount: '5000' }),
        chargeRow({ status: 'disputed' }),
        chargeRow({ status: 'charged_back' }),
        chargeRow({ status: 'action_required' }),
      ]),
    ).toBe(14_000);
  });
});

describe('the payer’s view', () => {
  it('lists what they owe and what they organized, with titles and the venue', async () => {
    const world = build();
    world.costShare.terms = termsOf();
    world.businesses.venue();
    world.store.put(
      settlementRow(),
      settlementRow({ id: 'no-venue', eventId: 'other', venueBusinessId: null }),
    );
    world.store.putCharge(
      chargeRow({ status: 'action_required', payBy: at(10), paidAt: null }),
      chargeRow({ id: CHARGE_B, settlementId: 'no-venue', status: 'paid', paidAt: T0 }),
      chargeRow({ id: 'orphan', settlementId: 'missing' }),
      chargeRow({ id: 'org', payerUserId: ORGANIZER, status: 'processing' }),
    );

    const mine = await world.views.mine(PAYER);

    expect(mine.charges).toHaveLength(2);
    expect(mine.charges[0]).toMatchObject({
      id: CHARGE_A,
      eventTitle: 'Friday dinner',
      venueName: 'The Venue',
      payable: true,
      payBy: at(10).toISOString(),
      paidAt: null,
    });
    expect(mine.charges[1]).toMatchObject({ venueName: null, payable: false });
    expect(mine.organized).toEqual([]);

    const organized = await world.views.mine(ORGANIZER);
    expect(organized.organized).toHaveLength(2);
    expect(organized.organized[0]).toMatchObject({
      id: SETTLEMENT,
      collectedAmount: 0,
      openCharges: 2,
    });
  });

  it('reads one of their charges, and nobody else’s', async () => {
    const world = build();
    world.store.put(settlementRow({ venueBusinessId: null }));
    world.store.putCharge(chargeRow());
    world.costShare.failTerms = true;

    expect(await world.views.myCharge(ORGANIZER, CHARGE_A)).toBeNull();
    expect(await world.views.myCharge(PAYER, 'missing')).toBeNull();
    expect(await world.views.myCharge(PAYER, CHARGE_A)).toMatchObject({
      id: CHARGE_A,
      eventTitle: null,
      venueName: null,
    });
    world.store.settlements.clear();
    expect(await world.views.myCharge(PAYER, CHARGE_A)).toBeNull();
  });

  it('reads a charge at a venue that cannot be named', async () => {
    const world = build();
    world.store.put(settlementRow());
    world.store.putCharge(chargeRow());
    world.businesses.fail = true;
    expect((await world.views.myCharge(PAYER, CHARGE_A))?.venueName).toBeNull();
  });
});

describe('the event’s view', () => {
  it('is nothing without a settlement, or for somebody who neither organizes nor pays', async () => {
    const world = build();
    expect(await world.views.forEvent(EVENT, PAYER)).toBeNull();
    world.store.put(settlementRow());
    world.store.putCharge(chargeRow());
    world.costShare.failOrganizes = true;
    expect(await world.views.forEvent(EVENT, 'stranger')).toBeNull();
  });

  it('shows the organizer every line by the apportionment table’s names', async () => {
    const world = build();
    world.costShare.terms = termsOf();
    world.costShare.organizer = true;
    world.businesses.venue();
    world.store.put(settlementRow());
    world.store.putCharge(
      chargeRow({ status: 'paid', paidAt: T0 }),
      chargeRow({ id: CHARGE_B, party: 'organizer', participantId: null, payerUserId: ORGANIZER }),
      chargeRow({ id: 'unnamed', participantId: 'not-on-table' }),
    );

    const view = await world.views.forEvent(EVENT, ORGANIZER);

    expect(view).toMatchObject({
      viewerIsOrganizer: true,
      venueName: 'The Venue',
      collectedAmount: 5_000,
      eventTitle: 'Friday dinner',
    });
    expect(view?.lines.map((line) => [line.name, line.paidAt])).toEqual([
      ['Pat', T0.toISOString()],
      ['Olive', null],
      ['Participant', null],
    ]);
  });

  it('shows a payer their own line, with generic names when the terms are gone', async () => {
    const world = build();
    world.costShare.failTerms = true;
    world.store.put(settlementRow({ venueBusinessId: null }));
    world.store.putCharge(
      chargeRow({ party: 'organizer', participantId: null }),
      chargeRow({ id: CHARGE_B, payerUserId: 'someone-else' }),
    );

    const view = await world.views.forEvent(EVENT, PAYER);

    expect(view).toMatchObject({ viewerIsOrganizer: false, venueName: null, eventTitle: null });
    expect(view?.lines.map((line) => [line.chargeId, line.name])).toEqual([
      [CHARGE_A, 'Organizer'],
    ]);
  });

  it('keeps a venue it cannot name', async () => {
    const world = build();
    world.store.put(settlementRow());
    world.store.putCharge(chargeRow());
    world.businesses.fail = true;
    expect((await world.views.forEvent(EVENT, PAYER))?.venueName).toBeNull();
  });
});

describe('the venue’s view', () => {
  it('shows each payout’s gross, fee and net, and nothing for one not yet recorded', async () => {
    const world = build();
    world.store.put(
      settlementRow({
        payoutTransactionId: 'payout',
        paidOutAt: T0,
        retainedAmount: '500',
      }),
      settlementRow({ id: 'pending', eventId: 'other', payoutTransactionId: 'missing' }),
      settlementRow({ id: 'none', eventId: 'third' }),
    );
    world.ledger.row({ id: 'payout', type: 'payout', amount: 9_500, feeAmount: 1_000 });
    world.store.putCharge(chargeRow({ status: 'paid' }));

    const page = await world.views.forBusiness(VENUE, { limit: 10, offset: 0 });

    expect(world.store.listFilters[0]).toMatchObject({ venueBusinessId: VENUE, limit: 10 });
    expect(page.total).toBe(3);
    expect(page.items[0]).toMatchObject({
      payoutGross: 9_500,
      payoutFee: 1_000,
      payoutAmount: 8_500,
      retainedAmount: 500,
      collectedAmount: 5_000,
      paidOutAt: T0.toISOString(),
    });
    for (const item of page.items.slice(1)) {
      expect(item).toMatchObject({ payoutGross: null, payoutAmount: null, paidOutAt: null });
    }
  });
});

describe('finance’s view', () => {
  it('lists with totals and each settlement’s disputes', async () => {
    const world = build();
    world.store.put(settlementRow());
    world.store.putCharge(chargeRow({ status: 'disputed' }));
    world.store.totalsRows = [
      { currency: 'GBP', total: 1, collected: 1, paidOut: 0, refunded: 0, count: 1 },
    ];

    const list = await world.views.forAdmin({ businessId: VENUE, limit: 5, offset: 0 });

    expect(list.total).toBe(1);
    expect(list.totals).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ openDisputes: 1, collectedAmount: 5_000 });
    expect(world.store.listFilters[0]).toMatchObject({ venueBusinessId: VENUE, offset: 0 });
  });

  it('details one settlement with its charges, log and the actions finance may take', async () => {
    const world = build();
    expect(await world.views.adminDetail(SETTLEMENT)).toBeNull();
    expect(await world.views.adminOne(SETTLEMENT)).toBeNull();

    world.store.put(settlementRow({ status: 'collected', payoutStatus: 'failed' }));
    world.store.putCharge(
      chargeRow({ status: 'paid', payBy: at(1), paidAt: T0 }),
      chargeRow({ id: CHARGE_B, status: 'action_required' }),
    );
    world.store.transitionRows = [
      {
        subject: 'settlement',
        chargeId: null,
        settlementId: SETTLEMENT,
        fromStatus: null,
        toStatus: 'scheduled',
        actorType: 'system',
        reason: 'event_confirmed',
        at: T0,
      },
      {
        subject: 'charge',
        chargeId: CHARGE_A,
        settlementId: SETTLEMENT,
        fromStatus: 'scheduled',
        toStatus: 'paid',
        actorType: 'provider',
        reason: 'payment_succeeded',
        at: T0,
      },
    ] as never;

    const detail = await world.views.adminDetail(SETTLEMENT);

    expect(detail?.charges[0]).toMatchObject({
      payBy: at(1).toISOString(),
      paidAt: T0.toISOString(),
    });
    expect(detail?.transitions.map((row) => row.subjectId)).toEqual([SETTLEMENT, CHARGE_A]);
    expect(detail?.actions).toEqual({
      retryPayout: true,
      releaseHold: false,
      refund: true,
      cancel: false,
    });
    expect(await world.views.adminOne(SETTLEMENT)).toMatchObject({ id: SETTLEMENT });
  });
});

describe('the controllers', () => {
  const principal = { id: PAYER } as Principal;

  it('answers a missing charge, event settlement or admin detail as 404', async () => {
    const world = build();
    const me = new MeSettlementsController(world.views, {} as never);
    const event = new EventSettlementController(world.views);
    const admin = new AdminSettlementsController(world.views, {} as never, {} as never);

    await expect(me.charge(principal, CHARGE_A)).rejects.toBeInstanceOf(NotFoundException);
    await expect(event.read(principal, EVENT)).rejects.toBeInstanceOf(NotFoundException);
    await expect(admin.detail(SETTLEMENT)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('reads through the views', async () => {
    const world = build();
    world.store.put(settlementRow());
    world.store.putCharge(chargeRow());
    const me = new MeSettlementsController(world.views, {} as never);
    const event = new EventSettlementController(world.views);
    const business = new BusinessSettlementsController(world.views);
    const admin = new AdminSettlementsController(world.views, {} as never, {} as never);

    expect((await me.mine(principal)).charges).toHaveLength(1);
    expect(await me.charge(principal, CHARGE_A)).toMatchObject({ id: CHARGE_A });
    expect(await event.read(principal, EVENT)).toMatchObject({ id: SETTLEMENT });
    expect((await business.list(VENUE, {} as never)).total).toBe(1);
    await business.list(VENUE, { status: 'collected', limit: 2, offset: 4 } as never);
    expect(world.store.listFilters.at(-1)).toMatchObject({
      status: 'collected',
      limit: 2,
      offset: 4,
    });
    expect((await admin.list({} as never)).total).toBe(1);
    await admin.list({ limit: 1, offset: 1, eventId: EVENT } as never);
    expect(await admin.detail(SETTLEMENT)).toMatchObject({ settlement: { id: SETTLEMENT } });
  });

  it('pays through the pay service and maps its refusals', async () => {
    const pay = {
      intent: async (chargeId: string, auth: object) => ({ chargeId, auth }),
      linkView: async () => {
        throw new SettlementRejectedError('closed', 'gone');
      },
    };
    const me = new MeSettlementsController({} as never, pay as never);
    const link = new PayLinkController(pay as never);

    expect(await me.intent(principal, CHARGE_A)).toEqual({
      chargeId: CHARGE_A,
      auth: { userId: PAYER },
    });
    expect(await link.intent(CHARGE_A, { token: 'tok' } as never)).toEqual({
      chargeId: CHARGE_A,
      auth: { token: 'tok' },
    });
    await expect(link.view(CHARGE_A, { t: 'tok' } as never)).rejects.toMatchObject({ status: 410 });
  });

  it('acts for finance and answers the settlement it acted on', async () => {
    const world = build();
    world.store.put(settlementRow());
    const acted: string[] = [];
    const settlements = {
      releaseHold: async (_id: string, actor: { id: string }) =>
        void acted.push(`release:${actor.id}`),
    };
    const payouts = {
      retryPayout: async (_id: string, admin: string) => void acted.push(`payout:${admin}`),
      refundByAdmin: async (_id: string, admin: string) => void acted.push(`refund:${admin}`),
      cancelByAdmin: async (_id: string, admin: string) => void acted.push(`cancel:${admin}`),
    };
    const admin = new AdminSettlementsController(
      world.views,
      settlements as never,
      payouts as never,
    );
    const staff = { id: ADMIN } as Principal;

    await admin.release(staff, SETTLEMENT);
    await admin.payout(staff, SETTLEMENT);
    await admin.refund(staff, SETTLEMENT);
    expect(await admin.cancel(staff, SETTLEMENT)).toMatchObject({ id: SETTLEMENT });
    expect(acted).toEqual([
      `release:${ADMIN}`,
      `payout:${ADMIN}`,
      `refund:${ADMIN}`,
      `cancel:${ADMIN}`,
    ]);

    world.store.settlements.clear();
    await expect(admin.release(staff, SETTLEMENT)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('the data-rights contributor', () => {
  it('detaches on erasure and exports each charge with its settlement', async () => {
    const store = new FakeSettlementStore();
    store.detached = { charges: 2, organized: 1 };
    store.put(settlementRow());
    store.putCharge(
      chargeRow({ paidAt: T0 }),
      chargeRow({ id: CHARGE_B, settlementId: 'gone', refundedAmount: '100' }),
    );
    interface Registration {
      name: string;
      erase: (userId: string) => Promise<unknown>;
      exportFor: (userId: string) => Promise<Record<string, unknown>>;
    }
    const registered: Registration[] = [];
    const contributor = new SettlementDataRightsContributor(
      { register: (entry: Registration) => void registered.push(entry) } as never,
      store as never,
    );
    contributor.onModuleInit();
    const [entry] = registered;
    if (entry === undefined) throw new Error('not registered');

    expect(entry.name).toBe('settlements');
    expect(await entry.erase(PAYER)).toEqual({
      removed: {},
      retained: { settlement_charges: 2, settlements_organized: 1 },
    });
    const exported = (await entry.exportFor(PAYER))['settlementCharges'] as Record<
      string,
      unknown
    >[];
    expect(exported).toEqual([
      expect.objectContaining({
        id: CHARGE_A,
        eventId: EVENT,
        currency: 'GBP',
        paidAt: T0.toISOString(),
      }),
      expect.objectContaining({
        id: CHARGE_B,
        eventId: null,
        currency: null,
        refunded: 100,
        paidAt: null,
      }),
    ]);
  });
});

function announcerHarness(options: {
  contacts?: { participantId: string; email: string | null; phone: string | null }[];
  failPublish?: boolean;
  failTrigger?: boolean;
}) {
  const sent: {
    templateKey: string;
    recipients: unknown[];
    variables: Record<string, unknown>;
  }[] = [];
  const published: Record<string, unknown>[] = [];
  const costShare = new FakeCostShare();
  costShare.contacts = options.contacts ?? [];
  const announcer = new SettlementAnnouncer(
    {
      trigger: async (input: (typeof sent)[number]) => {
        if (options.failTrigger === true) throw new Error('queue down');
        sent.push(input);
        return { notificationId: 'n', enqueued: 1 };
      },
    } as never,
    {
      publish: async (event: Record<string, unknown>) => {
        if (options.failPublish === true) throw new Error('bus down');
        published.push(event);
      },
    } as never,
    new FakeConfigStore({ 'notification.web_base_url': 'https://jeiger.com' }) as never,
    costShare as never,
  );
  return { announcer, sent, published };
}

describe('the announcer’s corners', () => {
  it('tells nobody about an erased organizer’s share, or a guest with no contact', async () => {
    const erased = announcerHarness({});
    await erased.announcer.paymentDue({
      settlement: settlementRow(),
      charge: chargeRow({ payerUserId: null, participantId: null }),
      eventTitle: null,
      token: null,
      declined: false,
      now: T0,
    });
    expect(erased.sent).toHaveLength(0);
    expect(erased.published[0]).toMatchObject({
      payload: { change: 'charge_action_required', chargeId: CHARGE_A },
    });

    const noContact = announcerHarness({
      contacts: [{ participantId: PARTICIPANT, email: null, phone: null }],
    });
    await noContact.announcer.refunded({
      settlement: settlementRow(),
      charge: chargeRow({ payerUserId: null }),
      eventTitle: null,
      amount: 100,
      retained: false,
    });
    expect(noContact.sent).toHaveLength(0);
  });

  it('gives an account payer a receipt and a refund notice, and says zero hours with no window', async () => {
    const world = announcerHarness({});
    await world.announcer.charged({
      settlement: settlementRow({ decidedByRps: true }),
      charge: chargeRow(),
      eventTitle: 'Dinner',
    });
    await world.announcer.refunded({
      settlement: settlementRow(),
      charge: chargeRow(),
      eventTitle: null,
      amount: 4_000,
      retained: true,
    });
    await world.announcer.paymentDue({
      settlement: settlementRow(),
      charge: chargeRow({ payBy: null }),
      eventTitle: 'Dinner',
      token: null,
      declined: false,
      now: T0,
    });

    expect(world.sent.map((entry) => entry.templateKey)).toEqual([
      'account.settlement_charged',
      'account.settlement_refunded',
      'account.settlement_payment_due',
    ]);
    expect(world.sent[0]?.variables).toMatchObject({ decidedByRps: 'yes' });
    expect(world.sent[1]?.variables).toMatchObject({
      eventTitle: 'your event',
      amount: '£40.00',
      retained: 'yes',
    });
    expect(world.sent[2]?.variables).toMatchObject({ hoursLeft: 0, payUrl: '' });
    expect(world.published.map((event) => (event['payload'] as { change: string }).change)).toEqual(
      ['charge_paid', 'charge_action_required'],
    );
  });

  it('swallows a failed trigger and a failed publish', async () => {
    const world = announcerHarness({ failTrigger: true, failPublish: true });
    await expect(
      world.announcer.charged({
        settlement: settlementRow(),
        charge: chargeRow(),
        eventTitle: null,
      }),
    ).resolves.toBeUndefined();
    await expect(world.announcer.changed(settlementRow(), 'opened')).resolves.toBeUndefined();
  });

  it('sends a guest with a number no refund notice', async () => {
    const world = announcerHarness({
      contacts: [{ participantId: PARTICIPANT, email: null, phone: '+447700900123' }],
    });
    await world.announcer.refunded({
      settlement: settlementRow(),
      charge: chargeRow({ payerUserId: null }),
      eventTitle: null,
      amount: 1,
      retained: false,
    });
    expect(world.sent).toHaveLength(0);
  });
});

const bySubject = (name: string, payload?: Record<string, unknown>) =>
  ({ id: 'e', name, subject: { type: 'costshare', id: 'x' }, payload }) as never;

describe('the listener’s corners', () => {
  it('ignores envelopes that name no event, reads the event from the payload, and survives a failed move', async () => {
    const calls: string[] = [];
    const listener = new SettlementEventListener(
      {
        open: async (id: string) => void calls.push(`open:${id}`),
        eventRescheduled: async () => {
          throw new Error('db down');
        },
      } as never,
      { eventCancelled: async (id: string) => void calls.push(`cancel:${id}`) } as never,
    );

    await listener.onConfirmed(bySubject('event.confirmed', {}));
    await listener.onCancelled(bySubject('event.cancelled'));
    await listener.onUpdated(bySubject('event.updated', { change: 'schedule' }));
    await listener.onConfirmed(bySubject('event.confirmed', { eventId: EVENT }));
    await listener.onCancelled(bySubject('event.cancelled', { eventId: EVENT }));
    await expect(
      listener.onUpdated(bySubject('event.updated', { eventId: EVENT, change: 'schedule' })),
    ).resolves.toBeUndefined();

    expect(calls).toEqual([`open:${EVENT}`, `cancel:${EVENT}`]);
  });
});

describe('the queue’s corners', () => {
  it('re-enqueues the sweep while a batch is full', async () => {
    const added: { name: string; key?: string }[] = [];
    const processor = new SettlementProcessor(
      {
        add: async (_q: string, name: string, _d: unknown, options: { idempotencyKey?: string }) =>
          void added.push({ name, key: options.idempotencyKey }),
      } as never,
      { sweep: async () => 150 } as never,
      { sweep: async () => 60 } as never,
      new FakeConfigStore() as never,
    );
    const handle = (job: unknown) =>
      (processor as unknown as { handle: (job: unknown) => Promise<unknown> }).handle(job);

    expect(await handle({ name: 'settlement-sweep', data: undefined })).toEqual({
      touched: 210,
      more: true,
    });
    expect(added).toEqual([
      { name: 'settlement-sweep', key: expect.stringMatching(/^settlement-sweep:\d+$/u) },
    ]);
  });

  it('upserts the sweep schedule at boot, and survives a failure', async () => {
    const upserts: unknown[] = [];
    const ok = new SettlementSweepScheduler(
      {
        queueFor: () => ({
          upsertJobScheduler: async (...args: unknown[]) => void upserts.push(args),
        }),
      } as never,
      new FakeConfigStore() as never,
    );
    await ok.onApplicationBootstrap();
    expect(upserts).toEqual([
      ['settlement-sweep:v1', { pattern: '*/15 * * * *', tz: 'UTC' }, { name: 'settlement-sweep' }],
    ]);

    const failing = new SettlementSweepScheduler(
      {
        queueFor: () => {
          throw new Error('redis down');
        },
      } as never,
      new FakeConfigStore() as never,
    );
    await expect(failing.onApplicationBootstrap()).resolves.toBeUndefined();
  });

  it('keeps the scheduler quiet when the queue refuses', async () => {
    const { SettlementScheduler } =
      await import('../../../../src/modules/commerce/settlements/settlement-scheduler.js');
    const scheduler = new SettlementScheduler({
      add: async () => {
        throw new Error('redis down');
      },
    } as never);
    await expect(scheduler.charge('s1', T0, T0)).resolves.toBeUndefined();
  });
});
