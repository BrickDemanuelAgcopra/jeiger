/**
 * `/admin/venue-bookings` — §40's Events ▸ Venue Bookings, platform-wide
 * (P55 · TASK-055).
 *
 * The console is P54's list with no venue named, so what is worth asserting is
 * the two things that differ: **an absent `businessId` means every venue**, and
 * **the venue's name is resolved in one batch** with a row that outlives an
 * unresolvable name.
 */

import { describe, expect, it, vi } from 'vitest';

import { AdminVenueBookingsController } from '../../../src/modules/restaurant/admin-venue-bookings.controller.js';

const NOW = new Date('2026-09-15T18:00:00.000Z');

function booking(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    row: {
      id: 'b1',
      eventId: 'e1',
      businessId: 'biz1',
      slotStart: NOW,
      slotEnd: NOW,
      partySize: 2,
      status: 'requested',
      proposedSlotStart: null,
      proposedSlotEnd: null,
      capacityBlocked: false,
      preorder: [],
      notes: null,
      conversationId: null,
      decidedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      ...(over['row'] as Record<string, unknown> | undefined),
    },
    eventTitle: 'Dinner',
  };
}

function build(over: { items?: unknown[]; names?: Map<string, string> } = {}) {
  const items = over.items ?? [booking()];
  // The filter is captured rather than read off `mock.calls`: a `vi.fn` with no
  // declared parameters infers an empty tuple, so indexing it is a type error
  // even though the call really does carry two arguments.
  const list = vi.fn(async (filter: Record<string, unknown>, page: unknown) => {
    void page;
    filters.push(filter);
    return { items, total: items.length };
  });
  const filters: Record<string, unknown>[] = [];
  const anyById = vi.fn(async () => booking());
  const namesOf = vi.fn(async () => over.names ?? new Map([['biz1', 'Trattoria']]));
  const controller = new AdminVenueBookingsController(
    { list, anyById } as never,
    { namesOf } as never,
  );
  return { controller, list, filters, anyById, namesOf };
}

describe('the platform-wide bookings list', () => {
  it('names no venue when the caller does not, which is every venue', async () => {
    const { controller, filters } = build();
    await controller.list({} as never);
    expect(filters).toHaveLength(1);
    // Absent, not `undefined`: the store checks `!== undefined` before adding
    // its `business_id` clause, so the key must not be there at all.
    expect(Object.hasOwn(filters[0] as object, 'businessId')).toBe(false);
  });

  it('narrows to one venue, a status and a slot range', async () => {
    const { controller, list } = build();
    await controller.list({
      businessId: 'biz1',
      status: 'accepted',
      from: '2026-09-15T00:00:00.000Z',
      to: '2026-09-16T00:00:00.000Z',
      limit: 10,
      offset: 5,
    } as never);
    expect(list).toHaveBeenCalledWith(
      {
        businessId: 'biz1',
        status: 'accepted',
        from: new Date('2026-09-15T00:00:00.000Z'),
        to: new Date('2026-09-16T00:00:00.000Z'),
      },
      { limit: 10, offset: 5 },
    );
  });

  it('resolves venue names once for the page, de-duplicated', async () => {
    const { controller, namesOf } = build({
      items: [
        booking(),
        booking({ row: { id: 'b2' } }),
        booking({ row: { id: 'b3', businessId: 'biz2' } }),
      ],
    });
    await controller.list({} as never);
    expect(namesOf).toHaveBeenCalledTimes(1);
    expect(namesOf).toHaveBeenCalledWith(['biz1', 'biz2']);
  });

  it('keeps a row whose venue cannot be named', async () => {
    const { controller } = build({ names: new Map() });
    const page = await controller.list({} as never);
    // A booking somebody agreed to must not vanish because the venue behind it
    // was erased — the same rule `eventTitle` follows on the business console.
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.businessName).toBeNull();
  });

  it('reads one booking whichever venue it belongs to', async () => {
    const { controller, anyById } = build();
    const read = await controller.read({ bookingId: 'b1' } as never);
    expect(anyById).toHaveBeenCalledWith('b1');
    expect(read.businessName).toBe('Trattoria');
  });
});
