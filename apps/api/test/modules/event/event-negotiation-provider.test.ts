/**
 * `EventNegotiationProvider` — the write and read port the cost-share module
 * decides through (P45). It knows no rule: it maps rows to snapshots, writes
 * exactly the keys a patch names, and opens a sealed contact only for the
 * participants asked about.
 */

import { describe, expect, it, vi } from 'vitest';

import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import { EventNegotiationProvider } from '../../../src/modules/event/negotiation/event-negotiation.provider.js';

const EVENT = 'eeeeeeee-0000-4000-8000-00000000b201';
const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000b201';
const NOW = new Date('2026-09-20T12:00:00.000Z');
const MANAGER = {} as never;

function eventRow(overrides: Record<string, unknown> = {}) {
  return {
    id: EVENT,
    type: 'date',
    status: 'draft',
    state: 'Proposed',
    organizerUserId: ORGANIZER,
    groupId: null,
    currency: 'EUR',
    venueBusinessId: null,
    startsAt: NOW,
    costSchemeId: null,
    estimatedCostMinor: '12000',
    inviteExpiresAt: null,
    maxRounds: 3,
    title: 'Dinner',
    description: null,
    durationMin: 90,
    timezone: 'Europe/Berlin',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function participant(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    userId: null,
    name: 'Ann',
    status: 'Invited',
    sharePct: 50,
    respondedAt: null,
    inviteTokenHash: 'hash',
    inviteTokenUsedAt: null,
    emailEncrypted: Buffer.from('e'),
    phoneEncrypted: null,
    ...overrides,
  };
}

function harness(found: Record<string, unknown> | null = eventRow()) {
  const row = found ?? undefined;
  const store = {
    findById: vi.fn(async () => row),
    findForUpdate: vi.fn(async () => row),
    participantsFor: vi.fn(async () => [
      participant(),
      participant({
        id: 'p2',
        inviteTokenHash: null,
        emailEncrypted: null,
        phoneEncrypted: Buffer.from('p'),
      }),
    ]),
    themesFor: vi.fn(async () => ['product-1']),
    themeQuantitiesFor: vi.fn(async () => new Map([['product-1', 1]])),
    themeVariantsFor: vi.fn(async () => new Map()),
    negotiationPage: vi.fn(
      async (): Promise<{
        items: Record<string, unknown>[];
        counts: Map<string, Map<string, number>>;
        total: number;
      }> => ({ items: [], counts: new Map(), total: 0 }),
    ),
    update: vi.fn(async () => undefined),
    updateParticipant: vi.fn(async () => undefined),
    findParticipant: vi.fn(async () => undefined),
    findParticipantByTokenHash: vi.fn(async () => undefined),
    findParticipantByUser: vi.fn(async () => undefined),
  };
  const access = { loadEditable: vi.fn(async () => row) };
  const vault = { open: vi.fn((field: string) => `opened:${field}`) };
  const events = { updated: vi.fn(async () => undefined) };
  const provider = new EventNegotiationProvider(
    store as never,
    access as never,
    vault as never,
    events as never,
  );
  return { provider, store, access, vault, events };
}

describe('EventNegotiationProvider', () => {
  it('announces a schedule change, with the venue re-check only when asked', async () => {
    const h = harness();
    await h.provider.announceScheduleChange(EVENT, ORGANIZER, { reverifyVenue: true });
    await h.provider.announceScheduleChange(EVENT, null, { reverifyVenue: false });
    expect(h.events.updated.mock.calls).toEqual([
      [
        {
          eventId: EVENT,
          actorId: ORGANIZER,
          groupId: null,
          change: 'schedule',
          reverifyVenue: true,
        },
      ],
      [{ eventId: EVENT, actorId: null, groupId: null, change: 'schedule' }],
    ]);
    const gone = harness(null);
    await gone.provider.announceScheduleChange(EVENT, null, { reverifyVenue: true });
    expect(gone.events.updated).not.toHaveBeenCalled();
  });

  it('builds a snapshot with numeric money and whether a token was issued', async () => {
    const h = harness();
    const snapshot = await h.provider.snapshot(EVENT);
    expect(snapshot).toMatchObject({
      eventId: EVENT,
      estimatedCostMinor: 12_000,
      themeProductIds: ['product-1'],
    });
    expect(snapshot?.participants.map((p) => p.hasInviteToken)).toEqual([true, false]);
    expect(
      (
        await harness(eventRow({ estimatedCostMinor: null })).provider.lockForNegotiation(
          EVENT,
          MANAGER,
        )
      )?.estimatedCostMinor,
    ).toBeNull();
    expect(await harness(null).provider.snapshot(EVENT)).toBeUndefined();
    expect(await harness(null).provider.lockForNegotiation(EVENT, MANAGER)).toBeUndefined();
  });

  it('lists negotiations with a count for every participant status', async () => {
    const h = harness();
    h.store.negotiationPage.mockResolvedValue({
      items: [eventRow(), eventRow({ id: 'other' })],
      counts: new Map([[EVENT, new Map([['Accepted', 2]])]]),
      total: 2,
    });
    const page = await h.provider.listNegotiations({ limit: 10, offset: 0 });
    expect(page.total).toBe(2);
    expect(page.items[0]?.counts).toMatchObject({ Accepted: 2, Invited: 0 });
    expect(Object.values(page.items[1]?.counts ?? {}).every((n) => n === 0)).toBe(true);
  });

  it('writes only the keys a patch names', async () => {
    const h = harness();
    await h.provider.applyNegotiation(EVENT, {}, MANAGER);
    expect(h.store.update).not.toHaveBeenCalled();

    await h.provider.applyNegotiation(
      EVENT,
      {
        state: 'Confirmed',
        startsAt: NOW,
        venueBusinessId: 'b',
        costSchemeId: 'FIFTY_FIFTY',
        estimatedCostMinor: 5_000,
        inviteExpiresAt: NOW,
        maxRounds: 2,
        participants: [{ id: 'p1' }, { id: 'p2', status: 'Accepted', sharePct: 50 }],
      } as never,
      MANAGER,
    );
    expect(h.store.update).toHaveBeenCalledWith(
      EVENT,
      {
        state: 'Confirmed',
        startsAt: NOW,
        venueBusinessId: 'b',
        costSchemeId: 'FIFTY_FIFTY',
        estimatedCostMinor: '5000',
        inviteExpiresAt: NOW,
        maxRounds: 2,
      },
      MANAGER,
    );
    // A participant entry with nothing to change is skipped.
    expect(h.store.updateParticipant).toHaveBeenCalledTimes(1);
    expect(h.store.updateParticipant).toHaveBeenCalledWith(
      EVENT,
      'p2',
      { status: 'Accepted', sharePct: 50 },
      MANAGER,
    );

    await h.provider.applyNegotiation(EVENT, { estimatedCostMinor: null } as never, MANAGER);
    expect(h.store.update).toHaveBeenLastCalledWith(EVENT, { estimatedCostMinor: null }, MANAGER);
  });

  it('answers lookups by participant, token and user', async () => {
    const h = harness();
    expect(await h.provider.eventOfParticipant('p1')).toBeUndefined();
    expect(await h.provider.participantByInviteToken(EVENT, 'h')).toBeUndefined();
    expect(await h.provider.participantOfUser(EVENT, 'u')).toBeUndefined();
    h.store.findParticipant.mockResolvedValue({ eventId: EVENT } as never);
    h.store.findParticipantByTokenHash.mockResolvedValue({ id: 'p1' } as never);
    h.store.findParticipantByUser.mockResolvedValue({ id: 'p2' } as never);
    expect(await h.provider.eventOfParticipant('p1')).toBe(EVENT);
    expect(await h.provider.participantByInviteToken(EVENT, 'h')).toBe('p1');
    expect(await h.provider.participantOfUser(EVENT, 'u')).toBe('p2');
  });

  it('editableBy is a boolean for a refusal and rethrows anything else', async () => {
    const h = harness();
    expect(await h.provider.editableBy(ORGANIZER, EVENT)).toBe(true);
    h.access.loadEditable.mockRejectedValueOnce(new EventRejectedError('not_found', 'No.'));
    expect(await h.provider.editableBy('stranger', EVENT)).toBe(false);
    h.access.loadEditable.mockRejectedValueOnce(new Error('database down'));
    await expect(h.provider.editableBy('x', EVENT)).rejects.toThrow('database down');
  });

  it('invitation facts and contacts', async () => {
    const h = harness();
    expect(await h.provider.invitationFacts(EVENT)).toEqual({
      title: 'Dinner',
      description: null,
      startsAt: NOW,
      durationMin: 90,
      timezone: 'Europe/Berlin',
    });
    expect(await harness(null).provider.invitationFacts(EVENT)).toBeUndefined();

    const contacts = await h.provider.invitationContacts(EVENT, ['p1', 'p2', 'missing']);
    expect(contacts).toEqual([
      {
        participantId: 'p1',
        userId: null,
        name: 'Ann',
        email: 'opened:event_participants.email',
        phone: null,
      },
      {
        participantId: 'p2',
        userId: null,
        name: 'Ann',
        email: null,
        phone: 'opened:event_participants.phone',
      },
    ]);
    expect(await h.provider.invitationContacts(EVENT, [])).toEqual([]);
  });
});
