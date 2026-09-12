/**
 * The editorial slot console (`COL-1`, feature map §18 row 3).
 *
 * This controller is where the *combination* rules live — the ones
 * `class-validator` cannot state about a single field — so it is the one place
 * worth testing directly rather than through the store:
 *
 * 1. **A city slot must name a city, and a window must not end before it
 *    starts.** Both come from `CollectionEditorialSlotCreateSchema`, and the
 *    handler turns a schema issue into a 400 carrying the *first* message
 *    rather than a dump of every issue.
 * 2. **Only a listed collection can be pinned.** A private or unlisted one on a
 *    landing page is a link that 404s for everybody who follows it, so this is a
 *    400 and not a silent skip — and it is checked *before* the transaction
 *    opens, so a refusal writes nothing.
 * 3. **Every mutation records audit inside the same transaction**, with the
 *    before/after shaped as the response rather than as the entity.
 * 4. **A global slot (`locationId: null`) survives the city filter.** An editor
 *    previewing Lisbon has to see what Lisbon will actually show, which includes
 *    everything global.
 * 5. **Deleting a slot that is not there is a 404**, decided inside the
 *    transaction from the row it is about to remove — not from a second read.
 */

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../../src/modules/identity/identity.types.js';

import { AdminCollectionsController } from '../../../src/modules/content/collections/admin-collections.controller.js';

/** The operator taking every action below. A `Principal`, because the
 *  assertions read `ACTOR.id` — what `as never` would make unreadable. */
const ACTOR = { id: 'a0000000-0000-4000-8000-00000000000a' } as unknown as Principal;
const COLLECTION = '11111111-1111-4111-8111-111111111111';
const LOCATION = '22222222-2222-4222-8222-222222222222';

interface Harness {
  readonly controller: AdminCollectionsController;
  readonly audits: Record<string, unknown>[];
  readonly created: Record<string, unknown>[];
  readonly deleted: string[];
  /** True once `dataSource.transaction` has been entered. */
  readonly transactions: number[];
}

const slotRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'slot-1',
  kind: 'featured',
  collectionId: COLLECTION,
  locationId: null,
  position: 0,
  reason: 'Editor’s pick for launch week.',
  startsAt: null,
  endsAt: null,
  ...over,
});

const harness = (store: Record<string, unknown>): Harness => {
  const audits: Record<string, unknown>[] = [];
  const created: Record<string, unknown>[] = [];
  const deleted: string[] = [];
  const transactions: number[] = [];

  const dataSource = {
    transaction: async <T>(run: (manager: unknown) => Promise<T>): Promise<T> => {
      transactions.push(transactions.length + 1);
      return run({ marker: 'manager' });
    },
  };

  const wrapped: Record<string, unknown> = {
    createSlot: async (row: Record<string, unknown>) => {
      created.push(row);
      return slotRow({ ...row, id: 'slot-new' });
    },
    deleteSlot: async (id: string) => {
      deleted.push(id);
    },
    ...store,
  };

  const audit = {
    record: async (entry: Record<string, unknown>, manager: unknown) => {
      // The criterion is not "audit was written" but "audit was written *in this
      // transaction*": a row committed outside it would survive a rollback.
      expect(manager).toEqual({ marker: 'manager' });
      audits.push(entry);
    },
  };

  return {
    controller: new AdminCollectionsController(
      dataSource as never,
      wrapped as never,
      audit as never,
    ),
    audits,
    created,
    deleted,
    transactions,
  };
};

describe('listing editorial slots', () => {
  it('passes the kind filter to the store and projects every slot', async () => {
    const kinds: unknown[] = [];
    const { controller } = harness({
      listSlots: async (kind: unknown) => {
        kinds.push(kind);
        return [
          slotRow({
            startsAt: new Date('2026-07-01T00:00:00.000Z'),
            endsAt: new Date('2026-07-31T00:00:00.000Z'),
          }),
        ];
      },
    });

    const page = await controller.list({ kind: 'featured' } as never);

    expect(kinds).toEqual(['featured']);
    expect(page.items[0]).toEqual({
      id: 'slot-1',
      kind: 'featured',
      collectionId: COLLECTION,
      locationId: null,
      position: 0,
      reason: 'Editor’s pick for launch week.',
      startsAt: '2026-07-01T00:00:00.000Z',
      endsAt: '2026-07-31T00:00:00.000Z',
    });
  });

  it('returns every slot when no location is asked for', async () => {
    const { controller } = harness({
      listSlots: async () => [slotRow(), slotRow({ id: 's2', locationId: LOCATION })],
    });

    const page = await controller.list({} as never);

    expect(page.items.map((item) => item.id)).toEqual(['slot-1', 's2']);
  });

  it('keeps global slots when filtering by city, and drops other cities', async () => {
    const { controller } = harness({
      listSlots: async () => [
        slotRow({ id: 'global', locationId: null }),
        slotRow({ id: 'here', locationId: LOCATION }),
        slotRow({ id: 'elsewhere', locationId: '33333333-3333-4333-8333-333333333333' }),
      ],
    });

    const page = await controller.list({ locationId: LOCATION } as never);

    expect(page.items.map((item) => item.id)).toEqual(['global', 'here']);
  });
});

describe('pinning a collection', () => {
  const body = {
    kind: 'featured',
    collectionId: COLLECTION,
    reason: 'Editor’s pick for launch week.',
  };

  it('defaults the location to null, the position to 0 and both dates to null', async () => {
    const { controller, created, audits, transactions } = harness({
      findById: async () => ({ id: COLLECTION, visibility: 'public' }),
    });

    const slot = await controller.create(ACTOR, body as never);

    expect(created[0]).toEqual({
      kind: 'featured',
      collectionId: COLLECTION,
      locationId: null,
      position: 0,
      reason: body.reason,
      startsAt: null,
      endsAt: null,
      createdBy: ACTOR.id,
    });
    expect(transactions).toEqual([1]);
    expect(audits[0]).toMatchObject({
      actorId: ACTOR.id,
      action: 'collection.editorial.create',
      entityType: 'collection_editorial_slot',
      before: null,
    });
    expect(slot.id).toBe('slot-new');
  });

  it('parses the window into Dates and keeps the position it was given', async () => {
    const { controller, created } = harness({
      findById: async () => ({ id: COLLECTION, visibility: 'public' }),
    });

    await controller.create(ACTOR, {
      ...body,
      kind: 'city',
      locationId: LOCATION,
      position: 3,
      startsAt: '2026-07-01T00:00:00.000Z',
      endsAt: '2026-07-31T00:00:00.000Z',
    } as never);

    expect(created[0]).toMatchObject({
      locationId: LOCATION,
      position: 3,
      startsAt: new Date('2026-07-01T00:00:00.000Z'),
      endsAt: new Date('2026-07-31T00:00:00.000Z'),
    });
  });

  it('refuses a city slot that names no city, before opening a transaction', async () => {
    const { controller, created, transactions } = harness({
      findById: async () => {
        throw new Error('the schema check must answer first');
      },
    });

    await expect(
      controller.create(ACTOR, { ...body, kind: 'city' } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(created).toEqual([]);
    expect(transactions).toEqual([]);
  });

  it('refuses a window that ends before it starts', async () => {
    const { controller } = harness({
      findById: async () => ({ id: COLLECTION, visibility: 'public' }),
    });

    await expect(
      controller.create(ACTOR, {
        ...body,
        startsAt: '2026-07-31T00:00:00.000Z',
        endsAt: '2026-07-01T00:00:00.000Z',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('404s a collection that does not exist', async () => {
    const { controller, transactions } = harness({ findById: async () => null });

    await expect(controller.create(ACTOR, body as never)).rejects.toBeInstanceOf(NotFoundException);
    expect(transactions).toEqual([]);
  });

  it('refuses to pin a collection nobody else can see', async () => {
    await Promise.all(
      ['private', 'unlisted'].map(async (visibility) => {
        const { controller, transactions } = harness({
          findById: async () => ({ id: COLLECTION, visibility }),
        });

        await expect(controller.create(ACTOR, body as never)).rejects.toThrow(
          /Only a public collection can be featured/,
        );
        expect(transactions).toEqual([]);
      }),
    );
  });
});

describe('unpinning a collection', () => {
  it('deletes the slot and records the before state', async () => {
    const { controller, deleted, audits, transactions } = harness({
      slotById: async (id: string, manager: unknown) => {
        expect(manager).toEqual({ marker: 'manager' });
        return slotRow({ id });
      },
    });

    await controller.remove(ACTOR, { slotId: 'slot-9' } as never);

    expect(deleted).toEqual(['slot-9']);
    expect(transactions).toEqual([1]);
    expect(audits[0]).toMatchObject({
      actorId: ACTOR.id,
      action: 'collection.editorial.delete',
      entityId: 'slot-9',
      after: null,
    });
    expect((audits[0] as { before: { id: string } }).before.id).toBe('slot-9');
  });

  it('404s a slot that is not there, and deletes nothing', async () => {
    const { controller, deleted, audits } = harness({ slotById: async () => null });

    await expect(controller.remove(ACTOR, { slotId: 'slot-9' } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(deleted).toEqual([]);
    expect(audits).toEqual([]);
  });
});
