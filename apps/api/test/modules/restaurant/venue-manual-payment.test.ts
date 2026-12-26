/**
 * TASK-282 acceptance (`EVT-26`, `BIZ-11`; PRD §12 q1494–q1496): the venue's
 * country, profile and flag decide the rail; a proof is taken once, for the exact
 * amount, with the payer's own receipt; the venue answers once, and only a
 * received payment confirms the hold.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { EventBookingFacts } from '../../../src/modules/event/bookings/event-bookings.port.js';
import type { VenueBookingRow } from '../../../src/modules/restaurant/entities/venue-booking.entity.js';
import { VenueBookingPaymentRow } from '../../../src/modules/restaurant/entities/venue-booking-payment.entity.js';
import type { VenuePaymentProfileRow } from '../../../src/modules/restaurant/entities/venue-payment-profile.entity.js';
import { VenueManualPaymentService } from '../../../src/modules/restaurant/venue-manual-payment.service.js';

const NOW = new Date('2027-03-01T10:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const at = (ms: number) => new Date(NOW.getTime() + ms);

const PROOF = { reference: ' 9012 345-678 ', amountMinor: 150_000, receiptMediaId: 'receipt-1' };
const PROFILE = {
  businessId: 'venue-1',
  active: true,
  qrMediaId: 'qr-1',
  accountName: 'Brick Courts',
  wallet: 'gcash',
  instructions: 'Send a screenshot',
} as unknown as VenuePaymentProfileRow;

function payment(over: Record<string, unknown> = {}): VenueBookingPaymentRow {
  return {
    id: 'pay-1',
    bookingId: 'booking-1',
    eventId: 'event-1',
    businessId: 'venue-1',
    payerUserId: 'organizer-1',
    status: 'due',
    amountMinor: '150000',
    currency: 'PHP',
    slotStart: at(48 * HOUR),
    dueAt: at(30 * MINUTE),
    paidAt: null,
    rail: 'manual_qr',
    proofReference: null,
    proofAmountMinor: null,
    proofMediaId: null,
    proofSubmittedAt: null,
    confirmBy: null,
    proofOutcome: null,
    proofDecidedAt: null,
    ...over,
  } as unknown as VenueBookingPaymentRow;
}

/** A payment whose proof the venue has not answered. */
const proven = (over: Record<string, unknown> = {}) =>
  payment({
    proofReference: '9012 345-678',
    proofAmountMinor: 150_000,
    proofMediaId: 'receipt-1',
    proofSubmittedAt: NOW,
    confirmBy: at(12 * HOUR),
    ...over,
  });

function setup() {
  const state = {
    flag: true,
    country: 'PH' as string | null,
    payment: null as VenueBookingPaymentRow | null,
    /** What the locked read sees, when it differs from the first read. */
    locked: undefined as VenueBookingPaymentRow | null | undefined,
    profile: PROFILE as VenuePaymentProfileRow | null,
    updateError: undefined as unknown,
    facts: { organizerUserId: 'organizer-1', title: 'Friday smash' } as
      Partial<EventBookingFacts> | undefined,
    booking: { id: 'booking-1', status: 'held' } as Partial<VenueBookingRow> | null,
    media: new Map<string, unknown>([
      [
        'receipt-1',
        { ownerType: 'venue_payment', ownerId: 'pay-1', kind: 'image', status: 'approved' },
      ],
      [
        'qr-1',
        { ownerType: 'venue_payment', ownerId: 'venue-1', kind: 'image', status: 'approved' },
      ],
    ]),
    urls: new Map([
      ['qr-1', 'https://cdn.test/qr'],
      ['receipt-1', 'https://cdn.test/receipt'],
    ]),
  };
  const update = vi.fn(async (_where: unknown, patch: object) => {
    if (state.updateError !== undefined) throw state.updateError;
    if (state.payment !== null) Object.assign(state.payment, patch);
  });
  const upsert = vi.fn(async (row: object) => {
    state.profile = row as VenuePaymentProfileRow;
  });
  const query = {
    setLock: () => query,
    where: () => query,
    getOne: async () => (state.locked === undefined ? state.payment : state.locked),
  };
  const getRepository = (entity: unknown) =>
    entity === VenueBookingPaymentRow
      ? { findOne: async () => state.payment, update, createQueryBuilder: () => query }
      : { findOne: async () => state.profile, upsert };
  const dataSource = {
    getRepository,
    transaction: async (run: (manager: unknown) => unknown) => run({ getRepository }),
  };
  const settings: Record<string, unknown> = {
    'venue.manual_payment_countries': ['PH'],
    'venue.manual_payment_minutes': 60,
    'venue.manual_confirm_hours': 12,
  };
  const store = {
    extendHold: vi.fn(async () => true),
    findById: vi.fn(async () => state.booking),
  };
  const bookings = {
    confirmHold: vi.fn(async (): Promise<unknown> => ({ id: 'booking-1' })),
    cancelForEvent: vi.fn(async () => undefined),
  };
  const venues = {
    countryOf: async () => state.country,
    bookingProfile: vi.fn(async (): Promise<unknown> => ({ name: 'Brick Courts' })),
  };
  const threads = { businessTeam: vi.fn(async () => ['owner-1', 'manager-1']) };
  const notifications = { trigger: vi.fn(async (_input: unknown) => undefined) };
  const service = new VenueManualPaymentService(
    dataSource as never,
    { isOn: async () => state.flag } as never,
    { get: async (key: string) => settings[key] } as never,
    venues as never,
    store as never,
    bookings as never,
    { factsFor: async () => state.facts } as never,
    {
      describe: async (id: string) => state.media.get(id) ?? null,
      reviewUrls: async () => state.urls,
    } as never,
    threads as never,
    notifications as never,
  );
  return { service, state, update, upsert, store, bookings, venues, threads, notifications };
}

let h: ReturnType<typeof setup>;
beforeEach(() => {
  h = setup();
});

describe('the rail (q1496)', () => {
  it('is the venue’s QR when the flag, the country and an active profile agree', async () => {
    expect(await h.service.railFor('venue-1')).toBe('manual_qr');
  });

  it.each([
    ['the flag is off', () => (h.state.flag = false)],
    ['the listing has no country', () => (h.state.country = null)],
    ['the country is not listed', () => (h.state.country = 'GB')],
    ['the venue has no profile', () => (h.state.profile = null)],
    ['the profile is off', () => (h.state.profile = { ...PROFILE, active: false })],
    ['the profile has no QR', () => (h.state.profile = { ...PROFILE, qrMediaId: null })],
  ])('is the card when %s', async (_name, arrange) => {
    arrange();
    expect(await h.service.railFor('venue-1')).toBe('card');
  });
});

describe('the hold while the organizer pays', () => {
  const held = (over: Partial<VenueBookingRow> = {}) =>
    ({
      id: 'booking-1',
      status: 'held',
      holdExpiresAt: at(10 * MINUTE),
      ...over,
    }) as VenueBookingRow;

  it('is stretched to the paying time, and the payment is due with it', async () => {
    const row = payment();
    await h.service.stretchForPaying(held(), row, NOW);
    expect(h.store.extendHold).toHaveBeenCalledWith('booking-1', at(HOUR));
    expect(h.update).toHaveBeenCalledWith({ id: 'pay-1', status: 'due' }, { dueAt: at(HOUR) });
    expect(row.dueAt).toEqual(at(HOUR));
  });

  it('is never shortened', async () => {
    const row = payment();
    await h.service.stretchForPaying(held({ holdExpiresAt: at(3 * HOUR) }), row, NOW);
    expect(row.dueAt).toEqual(at(3 * HOUR));
  });

  it('leaves a booking that is not a running hold alone', async () => {
    const row = payment();
    await h.service.stretchForPaying(held({ status: 'accepted' }), row, NOW);
    await h.service.stretchForPaying(held({ holdExpiresAt: null }), row, NOW);
    expect(h.store.extendHold).not.toHaveBeenCalled();
    h.store.extendHold.mockResolvedValueOnce(false);
    await h.service.stretchForPaying(held(), row, NOW);
    expect(h.update).not.toHaveBeenCalled();
    expect(row.dueAt).toEqual(at(30 * MINUTE));
  });
});

describe('the venue’s profile', () => {
  it('shows what is saved, with a URL to its QR', async () => {
    expect(await h.service.profile('venue-1')).toEqual({
      active: true,
      qrMediaId: 'qr-1',
      qrUrl: 'https://cdn.test/qr',
      accountName: 'Brick Courts',
      wallet: 'gcash',
      instructions: 'Send a screenshot',
      inUse: true,
    });
    h.state.urls.clear();
    expect((await h.service.profile('venue-1')).qrUrl).toBeNull();
  });

  it('reads as empty before one is saved', async () => {
    h.state.profile = null;
    expect(await h.service.profile('venue-1')).toEqual({
      active: false,
      qrMediaId: null,
      qrUrl: null,
      accountName: '',
      wallet: 'gcash',
      instructions: null,
      inUse: false,
    });
  });

  const write = {
    active: true,
    qrMediaId: 'qr-1',
    accountName: 'Courts',
    wallet: 'gcash' as const,
    instructions: '',
  };

  it('saves the write, an empty instruction as none', async () => {
    const saved = await h.service.putProfile('venue-1', write, 'owner-1');
    expect(saved).toMatchObject({ accountName: 'Courts', instructions: null, inUse: true });
    expect(h.upsert).toHaveBeenCalledWith(expect.objectContaining({ updatedBy: 'owner-1' }), [
      'businessId',
    ]);
  });

  it('keeps instructions, and takes a write without a QR', async () => {
    const saved = await h.service.putProfile(
      'venue-1',
      { ...write, active: false, qrMediaId: null, instructions: 'Ask at the desk' },
      'owner-1',
    );
    expect(saved).toMatchObject({ qrMediaId: null, instructions: 'Ask at the desk', inUse: false });
  });

  it.each([
    ['missing', undefined],
    ['another kind of upload', { ownerType: 'review', ownerId: 'venue-1', kind: 'image' }],
    ['another venue’s', { ownerType: 'venue_payment', ownerId: 'venue-2', kind: 'image' }],
    ['a video', { ownerType: 'venue_payment', ownerId: 'venue-1', kind: 'video' }],
    [
      'rejected by moderation',
      { ownerType: 'venue_payment', ownerId: 'venue-1', kind: 'image', status: 'rejected' },
    ],
  ])('refuses a QR that is %s', async (_name, facts) => {
    h.state.media.set('qr-1', facts);
    await expect(h.service.putProfile('venue-1', write, 'owner-1')).rejects.toMatchObject({
      reason: 'qr_invalid',
      fieldErrors: [{ path: 'qrMediaId' }],
    });
    expect(h.upsert).not.toHaveBeenCalled();
  });
});

describe('the organizer’s view', () => {
  it('names the account to pay before any proof', async () => {
    expect(await h.service.organizerView(payment())).toEqual({
      qrUrl: 'https://cdn.test/qr',
      accountName: 'Brick Courts',
      wallet: 'gcash',
      instructions: 'Send a screenshot',
      proof: null,
      confirmBy: null,
      outcome: null,
    });
  });

  it('shows the proof sent and until when the venue may answer', async () => {
    const view = await h.service.organizerView(proven());
    expect(view.proof).toEqual({
      reference: '9012 345-678',
      amountMinor: 150_000,
      submittedAt: NOW.toISOString(),
      receiptUrl: 'https://cdn.test/receipt',
    });
    expect(view.confirmBy).toBe(at(12 * HOUR).toISOString());
  });

  it('survives a profile, an image or an amount that is gone', async () => {
    h.state.profile = null;
    expect(await h.service.organizerView(payment())).toMatchObject({
      qrUrl: null,
      accountName: '',
      wallet: 'qrph',
      instructions: null,
    });
    h.state.profile = PROFILE;
    h.state.urls.clear();
    const view = await h.service.organizerView(proven({ proofAmountMinor: null }));
    expect(view.qrUrl).toBeNull();
    expect(view.proof).toMatchObject({ amountMinor: 0, receiptUrl: null });
    const without = await h.service.organizerView(proven({ proofMediaId: null }));
    expect(without.proof?.receiptUrl).toBeNull();
    expect((await h.service.organizerView(proven({ proofReference: null }))).proof).toBeNull();
  });
});

describe('the organizer’s proof', () => {
  const submit = (write = PROOF, user = 'organizer-1') =>
    h.service.submitProof(user, 'event-1', write, NOW);

  it('is stored with its comparable reference, holds the slot and tells the venue’s team', async () => {
    h.state.payment = payment();
    await submit();
    expect(h.state.payment).toMatchObject({
      proofReference: '9012 345-678',
      proofReferenceKey: '9012345678',
      proofAmountMinor: 150_000,
      proofMediaId: 'receipt-1',
      proofSubmittedAt: NOW,
      confirmBy: at(12 * HOUR),
      dueAt: at(12 * HOUR),
      status: 'due',
    });
    expect(h.store.extendHold).toHaveBeenCalledWith('booking-1', at(12 * HOUR), expect.anything());
    expect(h.notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'business.venue_payment_proof',
        recipients: [{ userId: 'owner-1' }, { userId: 'manager-1' }],
        variables: expect.objectContaining({
          amount: '₱1,500.00',
          reference: '9012 345-678',
          eventTitle: 'Friday smash',
          businessName: 'Brick Courts',
        }),
        idempotencyKey: 'venue-payment-proof:pay-1',
      }),
    );
  });

  it('gives the venue no longer than the slot’s start', async () => {
    h.state.payment = payment({ slotStart: at(2 * HOUR) });
    await submit();
    expect(h.state.payment.confirmBy).toEqual(at(2 * HOUR));
  });

  it('is taken only from the event’s organizer', async () => {
    h.state.payment = payment();
    await expect(submit(PROOF, 'someone-else')).rejects.toMatchObject({ reason: 'not_found' });
    h.state.facts = undefined;
    await expect(submit()).rejects.toMatchObject({ reason: 'not_found' });
  });

  it.each([
    ['nothing was opened', null, 'not_due'],
    ['it is already paid', payment({ status: 'paid' }), 'not_due'],
    ['its time has run out', payment({ dueAt: NOW }), 'not_due'],
    ['the venue is paid by card', payment({ rail: 'card' }), 'not_manual'],
    ['the amount differs', payment({ amountMinor: '150001' }), 'amount_mismatch'],
    ['a proof was already sent', proven(), 'proof_sent'],
  ])('is refused when %s', async (_name, row, reason) => {
    h.state.payment = row;
    await expect(submit()).rejects.toMatchObject({ reason });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.notifications.trigger).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', undefined],
    ['another kind of upload', { ownerType: 'review', ownerId: 'pay-1', kind: 'image' }],
    ['another payment’s', { ownerType: 'venue_payment', ownerId: 'pay-2', kind: 'image' }],
    ['a video', { ownerType: 'venue_payment', ownerId: 'pay-1', kind: 'video' }],
    [
      'rejected by moderation',
      { ownerType: 'venue_payment', ownerId: 'pay-1', kind: 'image', status: 'rejected' },
    ],
  ])('is refused when its receipt is %s', async (_name, facts) => {
    h.state.payment = payment();
    h.state.media.set('receipt-1', facts);
    await expect(submit()).rejects.toMatchObject({
      reason: 'receipt_invalid',
      fieldErrors: [{ path: 'receiptMediaId' }],
    });
  });

  it.each([
    ['gone', null],
    ['void', payment({ status: 'void' })],
    ['out of time', payment({ dueAt: NOW })],
  ])('is decided under the lock: a payment %s by then is refused', async (_name, locked) => {
    h.state.payment = payment();
    h.state.locked = locked;
    await expect(submit()).rejects.toMatchObject({ reason: 'not_due' });
    expect(h.update).not.toHaveBeenCalled();
  });

  it('refuses a reference already sent for another booking, and passes on any other failure', async () => {
    h.state.payment = payment();
    h.state.updateError = Object.assign(new Error('duplicate key'), { code: '23505' });
    await expect(submit()).rejects.toMatchObject({
      reason: 'reference_used',
      fieldErrors: [{ path: 'reference', code: 'used' }],
    });
    h.state.updateError = new Error('connection lost');
    await expect(submit()).rejects.toThrow('connection lost');
    expect(h.notifications.trigger).not.toHaveBeenCalled();
  });

  it('stands when the venue cannot be told', async () => {
    h.state.payment = payment();
    h.notifications.trigger.mockRejectedValueOnce(new Error('queue down'));
    await expect(submit()).resolves.toBeUndefined();
    h.state.payment = payment();
    h.notifications.trigger.mockRejectedValueOnce('queue down');
    await expect(submit()).resolves.toBeUndefined();
    expect(h.state.payment.proofSubmittedAt).toEqual(NOW);
  });

  it('tells nobody when the venue has no team, and has words for what is unnamed', async () => {
    h.state.payment = payment();
    h.threads.businessTeam.mockResolvedValueOnce([]);
    await submit();
    expect(h.notifications.trigger).not.toHaveBeenCalled();
    h.state.payment = payment({ currency: 'not a currency' });
    h.state.facts = { organizerUserId: 'organizer-1' };
    h.venues.bookingProfile.mockResolvedValueOnce(undefined);
    await submit();
    expect(h.notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: expect.objectContaining({
          businessName: 'your venue',
          eventTitle: 'an event',
          amount: 'not a currency 150000',
        }),
      }),
    );
  });

  it('writes an amount in the currency’s own decimals', async () => {
    h.state.payment = payment({ currency: 'JPY' });
    await submit();
    expect(h.notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({ variables: expect.objectContaining({ amount: '¥150,000' }) }),
    );
  });
});

describe('the venue’s answer', () => {
  const decide = (outcome: 'received' | 'not_received') =>
    h.service.decide('venue-1', 'booking-1', outcome, 'manager-1', NOW);

  it('received: the payment is paid, the hold confirmed and the organizer told', async () => {
    h.state.payment = proven();
    expect(await decide('received')).toEqual({
      rail: 'manual_qr',
      status: 'paid',
      amountMinor: 150_000,
      currency: 'PHP',
      dueAt: at(30 * MINUTE).toISOString(),
      proof: expect.objectContaining({ receiptUrl: 'https://cdn.test/receipt' }),
      confirmBy: at(12 * HOUR).toISOString(),
      outcome: 'received',
      decidedAt: NOW.toISOString(),
    });
    expect(h.state.payment).toMatchObject({ paidAt: NOW, proofDecidedBy: 'manager-1' });
    expect(h.bookings.confirmHold).toHaveBeenCalledWith(h.state.booking, h.state.facts, NOW);
    expect(h.bookings.cancelForEvent).not.toHaveBeenCalled();
    expect(h.notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'events.venue_payment_decision',
        recipients: [{ userId: 'organizer-1' }],
        variables: expect.objectContaining({ received: 'yes', lapsed: '', amount: '₱1,500.00' }),
      }),
    );
  });

  it('not received: the payment is void, the booking withdrawn, nothing confirmed', async () => {
    h.state.payment = proven();
    expect(await decide('not_received')).toMatchObject({
      status: 'void',
      outcome: 'not_received',
    });
    expect(h.state.payment.paidAt).toBeNull();
    expect(h.bookings.confirmHold).not.toHaveBeenCalled();
    expect(h.bookings.cancelForEvent).toHaveBeenCalledWith(
      'event-1',
      'the venue did not receive the payment',
      'manager-1',
    );
    expect(h.notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: expect.objectContaining({ received: '', lapsed: '' }),
      }),
    );
  });

  it.each([
    ['there is no such payment', null, 'not_found'],
    ['it is paid by card', proven({ rail: 'card' }), 'not_manual'],
    ['no proof was sent', payment(), 'no_proof'],
    ['it was already answered', proven({ proofOutcome: 'received' }), 'decided'],
    ['the sweep voided it first', proven({ status: 'void' }), 'decided'],
  ])('is refused when %s', async (_name, row, reason) => {
    h.state.payment = row;
    await expect(decide('received')).rejects.toMatchObject({ reason });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.bookings.confirmHold).not.toHaveBeenCalled();
  });

  it('stays paid when the hold lapsed, is gone or its event is', async () => {
    h.state.payment = proven();
    h.bookings.confirmHold.mockResolvedValueOnce(null);
    expect(await decide('received')).toMatchObject({ status: 'paid' });

    h.bookings.confirmHold.mockClear();
    h.state.payment = proven();
    h.state.booking = null;
    expect(await decide('received')).toMatchObject({ status: 'paid' });
    h.state.payment = proven();
    h.state.booking = { id: 'booking-1', status: 'held' };
    h.state.facts = undefined;
    expect(await decide('received')).toMatchObject({ status: 'paid' });
    expect(h.bookings.confirmHold).not.toHaveBeenCalled();
  });

  it('withdraws no event’s booking when the payment names none', async () => {
    h.state.payment = proven({ eventId: null });
    expect(await decide('not_received')).toMatchObject({ status: 'void' });
    expect(h.bookings.cancelForEvent).not.toHaveBeenCalled();
    expect(h.notifications.trigger).not.toHaveBeenCalled();
  });

  it('reads as nothing for a booking without a payment, and without a proof as none', async () => {
    expect(await h.service.forVenue('venue-1', 'booking-1')).toBeNull();
    h.state.payment = payment();
    expect(await h.service.forVenue('venue-1', 'booking-1')).toMatchObject({
      proof: null,
      confirmBy: null,
      decidedAt: null,
    });
  });
});

describe('a proof nobody answered', () => {
  it('tells the organizer it lapsed, with words for what is gone', async () => {
    h.state.facts = undefined;
    h.venues.bookingProfile.mockResolvedValueOnce(undefined);
    await h.service.lapsed(proven({ proofAmountMinor: null, proofReference: null }));
    expect(h.notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: {
          eventId: 'event-1',
          eventTitle: 'your event',
          venueName: 'The venue',
          received: '',
          lapsed: 'yes',
          reference: '',
          amount: '₱1,500.00',
        },
        idempotencyKey: 'venue-payment-decision:pay-1',
      }),
    );
  });

  it('says nothing for a card, without a proof, once answered or to an erased payer', async () => {
    await h.service.lapsed(proven({ rail: 'card' }));
    await h.service.lapsed(payment());
    await h.service.lapsed(proven({ proofOutcome: 'received' }));
    await h.service.lapsed(proven({ payerUserId: null }));
    expect(h.notifications.trigger).not.toHaveBeenCalled();
  });

  it('does not fail the sweep when the organizer cannot be told', async () => {
    h.notifications.trigger.mockRejectedValueOnce(new Error('queue down'));
    await expect(h.service.lapsed(proven())).resolves.toBeUndefined();
    h.notifications.trigger.mockRejectedValueOnce('queue down');
    await expect(h.service.lapsed(proven())).resolves.toBeUndefined();
  });
});
