/**
 * `/admin/cost-share/proposals` — §40's Events ▸ Cost-Share Proposals, and the
 * rows `CS-9` asks to visualize (P55 · TASK-055).
 *
 * The console spans two modules' tables, so what is worth asserting is the
 * division of labour: the **event module filters and pages** its own rows, and
 * this module decorates the page with the scheme and the rounds from its own —
 * in one batch each, never one query per row.
 */

import { describe, expect, it, vi } from 'vitest';

import { AdminProposalsController } from '../../../src/modules/costshare/admin-proposals.controller.js';

const NOW = new Date('2026-09-15T10:00:00.000Z');

function listRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    eventId: 'e1',
    title: 'Dinner',
    type: 'date',
    state: 'Sent',
    organizerUserId: 'u1',
    startsAt: NOW,
    inviteExpiresAt: NOW,
    maxRounds: 3,
    counts: { Invited: 1, Accepted: 0, Rejected: 0, CounterProposed: 0 },
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function build(
  over: { items?: unknown[]; terms?: Map<string, unknown>; rounds?: Map<string, number> } = {},
) {
  const listNegotiations = vi.fn(async () => ({
    items: over.items ?? [listRow()],
    total: (over.items ?? [listRow()]).length,
  }));
  const termsForEvents = vi.fn(async () => over.terms ?? new Map());
  const roundCountsForEvents = vi.fn(async () => over.rounds ?? new Map());
  const adminView = vi.fn(async () => ({ eventId: 'e1', participants: [] }));
  const controller = new AdminProposalsController(
    { listNegotiations } as never,
    { termsForEvents, roundCountsForEvents } as never,
    { adminView } as never,
  );
  return { controller, listNegotiations, termsForEvents, roundCountsForEvents, adminView };
}

describe('the proposals list', () => {
  it('asks the event module for both cost-share kinds when no kind is named', async () => {
    const { controller, listNegotiations } = build();
    await controller.list({} as never);
    // Never every kind: a `standard` event has no negotiation, and listing one
    // would be an empty row in a console about negotiations.
    expect(listNegotiations).toHaveBeenCalledWith({
      types: ['meetup', 'date'],
      limit: 25,
      offset: 0,
    });
  });

  it('narrows to one kind and one state when asked', async () => {
    const { controller, listNegotiations } = build();
    await controller.list({ type: 'date', state: 'Confirmed', organizerUserId: 'u9' } as never);
    expect(listNegotiations).toHaveBeenCalledWith({
      types: ['date'],
      states: ['Confirmed'],
      organizerUserId: 'u9',
      limit: 25,
      offset: 0,
    });
  });

  it('decorates the page in one batch each, not one query per row', async () => {
    const { controller, termsForEvents, roundCountsForEvents } = build({
      items: [listRow(), listRow({ eventId: 'e2' })],
    });
    await controller.list({} as never);
    expect(termsForEvents).toHaveBeenCalledTimes(1);
    expect(roundCountsForEvents).toHaveBeenCalledTimes(1);
    expect(termsForEvents).toHaveBeenCalledWith(['e1', 'e2']);
  });

  it('carries the scheme and rounds used, and says so when neither exists yet', async () => {
    const { controller } = build({
      items: [listRow(), listRow({ eventId: 'e2' })],
      terms: new Map([['e1', { schemeCode: 'FIFTY_FIFTY' }]]),
      rounds: new Map([['e1', 2]]),
    });
    const page = await controller.list({} as never);
    expect(page.items[0]).toMatchObject({ scheme: 'FIFTY_FIFTY', roundsUsed: 2, maxRounds: 3 });
    // An event with no terms row is "no scheme chosen", which is a real state —
    // a draft whose organizer has not picked one — and not a missing row.
    expect(page.items[1]).toMatchObject({ scheme: null, roundsUsed: 0 });
  });

  it('carries the four counts a CS-9 rate is computed from', async () => {
    const { controller } = build({
      items: [listRow({ counts: { Invited: 1, Accepted: 2, Rejected: 0, CounterProposed: 1 } })],
    });
    const page = await controller.list({} as never);
    expect(page.items[0]?.counts).toEqual({
      Invited: 1,
      Accepted: 2,
      Rejected: 0,
      CounterProposed: 1,
    });
  });
});

describe('the round history', () => {
  it('delegates to the organizer view without an organizer', async () => {
    const { controller, adminView } = build();
    await controller.read({ eventId: 'e1' } as never);
    // One argument: the admin view applies no rule of its own, which is what
    // makes it the same builder rather than a second one.
    expect(adminView).toHaveBeenCalledWith('e1');
  });
});
