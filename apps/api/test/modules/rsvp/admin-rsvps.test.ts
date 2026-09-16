/**
 * `/admin/rsvps` — §40's RSVPs & Attendance ▸ RSVPs (P55 · TASK-055, `RSVP-1`).
 */

import { describe, expect, it, vi } from 'vitest';

import { AdminRsvpsController } from '../../../src/modules/rsvp/admin-rsvps.controller.js';

const NOW = new Date('2026-09-15T10:00:00.000Z');

function rsvp(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'r1',
    eventId: 'e1',
    groupId: null,
    userId: 'u1',
    status: 'going',
    guests: 1,
    answers: [],
    respondedAt: NOW,
    ...over,
  };
}

function build(over: { items?: unknown[]; names?: Map<string, string> } = {}) {
  const items = over.items ?? [rsvp()];
  const adminList = vi.fn(async () => ({ items, total: items.length }));
  const displayNamesOf = vi.fn(async () => over.names ?? new Map([['u1', 'Ada']]));
  const controller = new AdminRsvpsController({ adminList } as never, { displayNamesOf } as never);
  return { controller, adminList, displayNamesOf };
}

describe('the RSVP list', () => {
  it('pages with no filter by default', async () => {
    const { controller, adminList } = build();
    await controller.list({} as never);
    expect(adminList).toHaveBeenCalledWith({ limit: 25, offset: 0 });
  });

  it('filters by event, account and status', async () => {
    const { controller, adminList } = build();
    await controller.list({
      eventId: 'e1',
      userId: 'u1',
      status: ['going', 'maybe'],
      limit: 50,
      offset: 10,
    } as never);
    expect(adminList).toHaveBeenCalledWith({
      eventId: 'e1',
      userId: 'u1',
      statuses: ['going', 'maybe'],
      limit: 50,
      offset: 10,
    });
  });

  it('resolves display names once for the page, de-duplicated', async () => {
    const { controller, displayNamesOf } = build({
      items: [rsvp(), rsvp({ id: 'r2' }), rsvp({ id: 'r3', userId: 'u2' })],
    });
    await controller.list({} as never);
    expect(displayNamesOf).toHaveBeenCalledTimes(1);
    expect(displayNamesOf).toHaveBeenCalledWith(['u1', 'u2']);
  });

  it('keeps a row whose account has no name', async () => {
    const { controller } = build({ names: new Map() });
    const page = await controller.list({} as never);
    // `PROFILE_NAMES` leaves an unnamed account *absent* from its map, which is
    // what the `?? null` is for — and the answer still exists, which is the
    // thing this console is where somebody goes to prove.
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.displayName).toBeNull();
    expect(page.items[0]?.userId).toBe('u1');
  });
});
