/**
 * `COST_SHARE_SETTLEMENT` (P77 · `CS-8`; ADR-085): what a settlement is told
 * about a confirmed cost share, and nothing about one that is not.
 */

import { describe, expect, it } from 'vitest';

import { CostShareSettlementProvider } from '../../../src/modules/costshare/settlement/cost-share-settlement.provider.js';

const EVENT = '0c0c0c0c-7777-4777-8777-777777777701';
const ORGANIZER = '0c0c0c0c-7777-4777-8777-777777777702';
const PARTICIPANT = '0c0c0c0c-7777-4777-8777-777777777703';
const VENUE = '0c0c0c0c-7777-4777-8777-777777777704';
const CONFIRMED_AT = new Date('2026-10-01T12:00:00Z');

function provider(
  overrides: {
    state?: string;
    type?: string;
    scheme?: string;
    organizerPct?: number | null;
    override?: string | null;
    other?: string | null;
    trigger?: string;
  } = {},
) {
  const snapshot = {
    eventId: EVENT,
    type: overrides.type ?? 'date',
    state: overrides.state ?? 'Confirmed',
    organizerUserId: ORGANIZER,
    venueBusinessId: VENUE,
    startsAt: new Date('2026-10-05T19:00:00Z'),
    participants: [
      { id: PARTICIPANT, userId: 'u-lou', name: 'Lou', sharePct: 100, status: 'Accepted' },
    ],
  };
  const store = {
    termsFor: async () => ({
      eventId: EVENT,
      schemeCode: overrides.scheme ?? 'CUSTOM',
      organizerSharePct: overrides.organizerPct === undefined ? 0 : overrides.organizerPct,
      computedCostMinor: '4800',
      overrideCostMinor: overrides.override === undefined ? null : overrides.override,
      otherCostMinor: overrides.other === undefined ? null : overrides.other,
      currency: 'GBP',
    }),
    transitionsFor: async () => [
      { subject: 'event', toState: 'PartiallyAccepted', trigger: 'first_accept', at: new Date(0) },
      {
        subject: 'event',
        toState: 'Confirmed',
        trigger: overrides.trigger ?? 'rps_resolved',
        at: CONFIRMED_AT,
      },
    ],
  };
  const events = {
    snapshot: async () => snapshot,
    invitationContacts: async (_eventId: string, ids: readonly string[]) =>
      ids.map((participantId) => ({
        participantId,
        userId: null,
        name: 'Guest',
        email: 'guest@example.test',
        phone: null,
      })),
    editableBy: async (userId: string) => userId === ORGANIZER,
  };
  const bookings = {
    factsFor: async () => ({ title: 'Dinner', durationMin: 120 }),
  };
  return new CostShareSettlementProvider(store as never, events as never, bookings as never);
}

describe('COST_SHARE_SETTLEMENT', () => {
  it('answers a confirmed event with its parties, the final cost and when it was confirmed', async () => {
    const terms = await provider().termsFor(EVENT);
    expect(terms).toMatchObject({
      finalCostMinor: 4_800,
      currency: 'GBP',
      title: 'Dinner',
      durationMin: 120,
      confirmedAt: CONFIRMED_AT,
      decidedByRps: true,
      venueBusinessId: VENUE,
    });
    expect(terms?.parties).toEqual([
      { party: 'organizer', participantId: null, userId: ORGANIZER, name: 'Organizer', pct: 0 },
      { party: 'participant', participantId: PARTICIPANT, userId: 'u-lou', name: 'Lou', pct: 100 },
    ]);
  });

  it('charges the organizer’s override over the computed estimate (PDD §8.3)', async () => {
    expect((await provider({ override: '6000' }).termsFor(EVENT))?.finalCostMinor).toBe(6_000);
  });

  it('adds the organizer’s other costs to the computed estimate, and not to an override (TASK-230)', async () => {
    expect((await provider({ other: '700' }).termsFor(EVENT))?.finalCostMinor).toBe(5_500);
    expect(
      (await provider({ other: '700', override: '6000' }).termsFor(EVENT))?.finalCostMinor,
    ).toBe(6_000);
  });

  it('says a game decided it only for a CUSTOM split the game wrote, not a fallback', async () => {
    expect((await provider({ trigger: 'all_accepted' }).termsFor(EVENT))?.decidedByRps).toBe(false);
    expect(
      (await provider({ scheme: 'FIFTY_FIFTY', organizerPct: 50 }).termsFor(EVENT))?.decidedByRps,
    ).toBe(false);
  });

  it('answers nothing for an event that is not a confirmed cost share', async () => {
    expect(await provider({ state: 'PartiallyAccepted' }).termsFor(EVENT)).toBeUndefined();
    expect(await provider({ type: 'standard' }).termsFor(EVENT)).toBeUndefined();
    expect(await provider({ organizerPct: null }).termsFor(EVENT)).toBeUndefined();
  });

  it('opens contacts for the send only, and knows the organizer', async () => {
    const port = provider();
    expect(await port.contactsFor(EVENT, [])).toEqual([]);
    expect(await port.contactsFor(EVENT, [PARTICIPANT])).toEqual([
      { participantId: PARTICIPANT, email: 'guest@example.test', phone: null },
    ]);
    expect(await port.organizes(ORGANIZER, EVENT)).toBe(true);
    expect(await port.organizes('someone-else', EVENT)).toBe(false);
  });
});
